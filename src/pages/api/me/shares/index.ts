import type { APIRoute } from "astro";
import { env } from "cloudflare:workers";

import { startOfUtcDay } from "../../../../lib/time";
import { nowMs, requireUser, unavailable } from "../../../../server/accounts";
import { limitVisitor } from "../../../../server/edge";
import type { QuotaStore } from "../../../../server/exportQuota";
import { fail, json, readJson } from "../../../../server/http";
import { deleteShareImages, deleteSharesSql, shareStore } from "../../../../server/shares";
import {
  cleanShareEntry,
  newShareId,
  quotaRefusal,
  INSERT_SHARE_SQL,
  LIVE_STATUSES,
  SHARE_LIVE_MAX,
  SHARE_MAX_BYTES,
  SHARE_TTL_MS,
  SITE_STATS_KEY,
  SITE_STATS_SQL,
  SITE_STATS_TTL_SECONDS,
  type ShareQuota,
  USER_QUOTA_SQL,
  type ShareRow,
  toShare,
} from "../../../../server/sharesCore";

// Site-wide counts, at most ten minutes old, counting this request's link
// so the cache doesn't let a burst through.
const siteStats = async (
  dayStart: number,
  load: () => Promise<Pick<ShareQuota, "site_today" | "stored"> | null>
): Promise<Pick<ShareQuota, "site_today" | "stored">> => {
  const kv = env.LIMITS as QuotaStore | undefined;
  const key = `${SITE_STATS_KEY}:${dayStart}`;
  let cached: Pick<ShareQuota, "site_today" | "stored"> | null;
  try {
    cached = kv ? JSON.parse((await kv.get(key)) ?? "null") : null;
  } catch {
    cached = null;
  }
  const stats = cached ?? (await load()) ?? { site_today: 0, stored: 0 };
  const next = { site_today: stats.site_today + 1, stored: stats.stored + SHARE_MAX_BYTES };
  if (kv) {
    await kv.put(key, JSON.stringify(next), { expirationTtl: SITE_STATS_TTL_SECONDS }).catch(() => undefined);
  }
  return stats;
};

// The account's links that are up now, newest first.
export const GET: APIRoute = async (context) => {
  const auth = await requireUser(context);
  if (auth instanceof Response) {
    return auth;
  }
  try {
    const { results } = await auth.db
      .prepare(
        `SELECT id, created_at, expires_at, status, title, source_url, platform FROM shares
         WHERE user_id = ? AND status IN ${LIVE_STATUSES} AND expires_at > ?
         ORDER BY created_at DESC LIMIT ?`
      )
      .bind(auth.userId, nowMs(), SHARE_LIVE_MAX)
      .all<ShareRow>();
    return json({ shares: results.map(toShare), available: shareStore() !== null });
  } catch {
    return unavailable();
  }
};

// Makes a link waiting for its image, which comes next with PUT .../image.
export const POST: APIRoute = async (context) => {
  const auth = await requireUser(context);
  if (auth instanceof Response) {
    return auth;
  }
  if (!shareStore()) {
    return fail(503, "Public links aren't available right now.");
  }
  if ((await limitVisitor("SHARE_LIMIT", context, auth.userId)) > 0) {
    return fail(429, "Too many links at once. Try again in a minute.");
  }
  const entry = cleanShareEntry(await readJson(context.request));
  if (!entry) {
    return fail(400, "That post can't be shared.");
  }
  const now = nowMs();
  try {
    const dayStart = startOfUtcDay(now);
    const user = await auth.db
      .prepare(USER_QUOTA_SQL)
      .bind(auth.userId, dayStart, now)
      .first<Pick<ShareQuota, "today" | "up" | "blocked">>();
    if (!user) {
      return unavailable();
    }
    const site = await siteStats(dayStart, async () =>
      auth.db.prepare(SITE_STATS_SQL).bind(dayStart).first<Pick<ShareQuota, "site_today" | "stored">>()
    );
    const refusal = quotaRefusal({ ...user, ...site });
    if (refusal) {
      return fail(refusal.status, refusal.error);
    }
    const id = newShareId();
    const expiresAt = now + SHARE_TTL_MS;
    const inserted = await auth.db
      .prepare(INSERT_SHARE_SQL)
      .bind(
        id,
        auth.userId,
        entry.exportId,
        now,
        expiresAt,
        entry.platform,
        entry.sourceUrl,
        entry.title,
        entry.altText,
        dayStart
      )
      .run();
    if (inserted.meta.changes === 0) {
      return fail(429, "You've reached your limit for links. Try again later.");
    }
    return json({ id, expiresAt }, 201);
  } catch {
    return unavailable();
  }
};

// Deletes every link the account has up.
export const DELETE: APIRoute = async (context) => {
  const auth = await requireUser(context);
  if (auth instanceof Response) {
    return auth;
  }
  try {
    const { results } = await auth.db
      .prepare(deleteSharesSql("user_id = ?"))
      .bind(auth.userId)
      .all<{ id: string }>();
    context.locals.cfContext.waitUntil(deleteShareImages(results.map((row) => row.id)).catch(() => undefined));
    return json({ deleted: results.length });
  } catch {
    return unavailable();
  }
};

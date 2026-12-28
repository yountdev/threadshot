import type { APIRoute } from "astro";

import { startOfUtcDay } from "../../../../lib/time.ts";
import { nowMs, requireUser, unavailable } from "../../../../server/accounts.ts";
import { limitVisitor } from "../../../../server/edge.ts";
import type { QuotaStore } from "../../../../server/exportQuota.ts";
import { fail, json, readJson } from "../../../../server/http.ts";
import { deleteShareImages, deleteSharesSql, type ShareImages, shareStore } from "../../../../server/shares.ts";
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
} from "../../../../server/sharesCore.ts";
import { workerEnv } from "../../../../server/workerEnv.ts";

interface CachedSiteStats {
  site_today: number;
  stored: number;
  expiresAt: number;
}

const readSiteStats = async (kv: QuotaStore | undefined, key: string, now: number): Promise<CachedSiteStats | null> => {
  if (!kv) {
    return null;
  }
  try {
    const raw = JSON.parse((await kv.get(key)) ?? "null") as Partial<CachedSiteStats> | null;
    if (
      raw &&
      typeof raw.site_today === "number" &&
      typeof raw.stored === "number" &&
      typeof raw.expiresAt === "number" &&
      raw.expiresAt > now
    ) {
      return raw as CachedSiteStats;
    }
  } catch {
    // Cache miss or corrupt JSON falls back to D1.
  }
  return null;
};

const writeSiteStats = (kv: QuotaStore | undefined, key: string, stats: CachedSiteStats, now: number) => {
  if (!kv) {
    return;
  }
  const ttl = Math.max(60, Math.ceil((stats.expiresAt - now) / 1000));
  return kv.put(key, JSON.stringify(stats), { expirationTtl: ttl }).catch(() => undefined);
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
  const body = await readJson(context.request);
  if (body instanceof Response) {
    return body;
  }
  const entry = cleanShareEntry(body);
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
    const userRefusal = quotaRefusal({ ...user, site_today: 0, stored: 0 });
    if (userRefusal) {
      return fail(userRefusal.status, userRefusal.error);
    }

    const kv = workerEnv().LIMITS as QuotaStore | undefined;
    const statsKey = `${SITE_STATS_KEY}:${dayStart}`;
    const cached = await readSiteStats(kv, statsKey, now);
    const site: CachedSiteStats =
      cached ??
      ({
        ...((await auth.db
          .prepare(SITE_STATS_SQL)
          .bind(dayStart)
          .first<Pick<ShareQuota, "site_today" | "stored">>()) ?? { site_today: 0, stored: 0 }),
        expiresAt: now + SITE_STATS_TTL_SECONDS * 1000,
      });

    const refusal = quotaRefusal({ ...user, site_today: site.site_today, stored: site.stored });
    if (refusal) {
      if (!cached) {
        await writeSiteStats(kv, statsKey, site, now);
      }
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
        dayStart,
        entry.parts
      )
      .run();
    if (inserted.meta.changes === 0) {
      if (!cached) {
        await writeSiteStats(kv, statsKey, site, now);
      }
      return fail(429, "You've reached your limit for links. Try again later.");
    }
    await writeSiteStats(
      kv,
      statsKey,
      {
        site_today: site.site_today + 1,
        stored: site.stored + SHARE_MAX_BYTES * entry.parts,
        expiresAt: site.expiresAt,
      },
      now
    );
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
      .all<ShareImages>();
    context.locals.cfContext.waitUntil(deleteShareImages(results).catch(() => undefined));
    return json({ deleted: results.length });
  } catch {
    return unavailable();
  }
};

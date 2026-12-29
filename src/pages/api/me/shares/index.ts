import type { APIRoute } from "astro";

import { startOfUtcDay } from "../../../../lib/time";
import { nowMs, requireUser, unavailable } from "../../../../server/accounts";
import { limitVisitor } from "../../../../server/edge";
import { fail, json, readJson } from "../../../../server/http";
import { deleteShareImages, deleteSharesSql, type ShareImages, shareStore } from "../../../../server/shares";
import { defaultSiteStatsCache, loadSiteStats, writeSiteStats } from "../../../../server/shareSiteStats";
import {
  cleanShareEntry,
  newShareId,
  quotaRefusal,
  INSERT_SHARE_SQL,
  LIVE_STATUSES,
  SHARE_LIVE_MAX,
  SHARE_MAX_BYTES,
  SHARE_TTL_MS,
  type ShareQuota,
  USER_QUOTA_SQL,
  type ShareRow,
  toShare,
} from "../../../../server/sharesCore";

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
    const userRefusal = quotaRefusal({ ...user, site_today: 0, stored: 0 });
    if (userRefusal) {
      return fail(userRefusal.status, userRefusal.error);
    }

    const cache = defaultSiteStatsCache();
    const { stats: site, cached, key: statsKey } = await loadSiteStats(auth.db, dayStart, now, {
      cache,
      origin: context.url.origin,
    });

    const refusal = quotaRefusal({ ...user, site_today: site.site_today, stored: site.stored });
    if (refusal) {
      if (!cached) {
        await writeSiteStats(cache, statsKey, site, now);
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
        await writeSiteStats(cache, statsKey, site, now);
      }
      return fail(429, "You've reached your limit for links. Try again later.");
    }
    await writeSiteStats(
      cache,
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

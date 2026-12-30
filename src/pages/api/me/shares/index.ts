import type { APIRoute } from "astro";

import { startOfUtcDay } from "../../../../lib/time";
import { nowMs, requireUser, unavailable } from "../../../../server/accounts";
import { limitVisitor } from "../../../../server/edge";
import { fail, json, readJson } from "../../../../server/http";
import { deleteShareImages, deleteSharesSql, type ShareImages, shareStore } from "../../../../server/shares";
import {
  cleanShareEntry,
  INSERT_SHARE_SQL,
  LIVE_STATUSES,
  newShareId,
  quotaRefusal,
  READ_SITE_STATS_SQL,
  releaseShareBytesSql,
  RESERVE_SITE_STATS_SQL,
  SHARE_LIVE_MAX,
  SHARE_MAX_BYTES,
  SHARE_TTL_MS,
  type ShareQuota,
  type ShareRow,
  type SiteStatsRow,
  toShare,
  USER_QUOTA_SQL,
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
    const [userResult, siteResult] = await auth.db.batch([
      auth.db.prepare(USER_QUOTA_SQL).bind(auth.userId, dayStart, now),
      auth.db.prepare(READ_SITE_STATS_SQL),
    ]);
    const user = userResult.results[0] as Pick<ShareQuota, "today" | "up" | "blocked"> | undefined;
    const siteRow = siteResult.results[0] as SiteStatsRow | undefined;
    if (!user || !siteRow) {
      return unavailable();
    }
    const siteToday = siteRow.day_start < dayStart ? 0 : siteRow.site_today;
    const refusal = quotaRefusal({ ...user, site_today: siteToday, stored: siteRow.stored_bytes }, entry.parts);
    if (refusal) {
      return fail(refusal.status, refusal.error);
    }

    const id = newShareId();
    const expiresAt = now + SHARE_TTL_MS;
    const [inserted, , latestSite] = await auth.db.batch([
      auth.db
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
        ),
      auth.db.prepare(RESERVE_SITE_STATS_SQL).bind(id, dayStart, SHARE_MAX_BYTES * entry.parts),
      auth.db.prepare(READ_SITE_STATS_SQL),
    ]);
    if (inserted.meta.changes === 0) {
      const current = latestSite.results[0] as SiteStatsRow | undefined;
      if (current) {
        const currentSiteToday = current.day_start < dayStart ? 0 : current.site_today;
        const siteRefusal = quotaRefusal(
          { today: 0, up: 0, blocked: 0, site_today: currentSiteToday, stored: current.stored_bytes },
          entry.parts
        );
        if (siteRefusal) {
          return fail(siteRefusal.status, siteRefusal.error);
        }
      }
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
    const [, deleted] = await auth.db.batch([
      auth.db.prepare(releaseShareBytesSql("user_id = ?")).bind(auth.userId),
      auth.db.prepare(deleteSharesSql("user_id = ?")).bind(auth.userId),
    ]);
    const results = deleted.results as ShareImages[];
    context.locals.cfContext.waitUntil(deleteShareImages(results).catch(() => undefined));
    return json({ deleted: results.length });
  } catch {
    return unavailable();
  }
};

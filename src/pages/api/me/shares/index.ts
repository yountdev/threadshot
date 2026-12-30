import type { APIRoute } from "astro";

import { nowMs, requireUser, unavailable } from "../../../../server/accounts";
import { limitVisitor } from "../../../../server/edge";
import { fail, json, readJson } from "../../../../server/http";
import { deleteShareImages, deleteSharesSql, type ShareImages, shareStore } from "../../../../server/shares";
import { defaultSiteStatsCache, reserveShare } from "../../../../server/shareSiteStats";
import {
  cleanShareEntry,
  LIVE_STATUSES,
  SHARE_LIVE_MAX,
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
    const result = await reserveShare(auth.db, auth.userId, entry, now, {
      cache: defaultSiteStatsCache(),
      origin: context.url.origin,
    });
    if (!result.ok) {
      return "unavailable" in result ? unavailable() : fail(result.status, result.error);
    }
    return json({ id: result.id, expiresAt: result.expiresAt }, 201);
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

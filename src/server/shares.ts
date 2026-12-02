import type { APIContext } from "astro";
import { env } from "cloudflare:workers";

import { requireUser } from "./accounts";
import { isAdmin } from "./adminStats";
import { hmacSha256Hex, sha256Hex } from "./authCore";
import { shareKey, UNDER_CHILD_SAFETY_SQL, UP_STATUSES } from "./sharesCore";

// A version without the R2 binding can't make or show links.
export const shareStore = () => ((env as unknown as Record<string, unknown>).SHARES as R2Bucket | undefined) ?? null;

export const deleteShareImages = async (ids: string[]) => {
  const store = shareStore();
  for (let at = 0; store && at < ids.length; at += 1000) {
    await store.delete(ids.slice(at, at + 1000).map(shareKey));
  }
};

// Marks links deleted and returns their ids, for the images to go after.
// Open reports stay, so a link deleted while under review still shows up.
// The row stays until it would have expired, so the page says it was
// deleted and the day's count still holds it.
export const deleteSharesSql = (where: string) =>
  `UPDATE shares SET status = 'deleted'
   WHERE ${where} AND status IN ${UP_STATUSES} AND NOT ${UNDER_CHILD_SAFETY_SQL} RETURNING id`;

// For account deletion: every record of the account's links goes, except
// removals and links with open reports, which stay for review.
export const ERASE_SHARES_SQL = `DELETE FROM shares
  WHERE user_id = ? AND status <> 'removed' AND reports = 0 AND NOT ${UNDER_CHILD_SAFETY_SQL} RETURNING id`;

// One person counts once per link. Keyed with a Worker secret when there is
// one, so the hash can't be reversed by trying every address.
export const reporterKey = async (visitor: string, shareId: string) => {
  const vars = env as unknown as Record<string, unknown>;
  const secret = (vars.SHARE_REPORT_KEY ?? vars.TURNSTILE_SECRET_KEY) as string | undefined;
  const text = `share-report|${shareId}|${visitor}`;
  return (secret ? await hmacSha256Hex(secret, text) : await sha256Hex(text)).slice(0, 32);
};

// For admin routes: a signed-in user listed in ADMIN_USER_IDS, or a 404 so
// the route looks like it isn't there.
export const requireAdmin = async (context: APIContext) => {
  const auth = await requireUser(context);
  if (auth instanceof Response) {
    return auth.status === 403 ? auth : new Response(null, { status: 404 });
  }
  return isAdmin(auth.userId, (env as unknown as Record<string, string | undefined>).ADMIN_USER_IDS)
    ? auth
    : new Response(null, { status: 404 });
};

export const imageHeaders = (contentType: string, cache: string) => ({
  "Content-Type": contentType === "image/jpeg" ? "image/jpeg" : "image/png",
  "Cache-Control": cache,
  "X-Content-Type-Options": "nosniff",
  "X-Robots-Tag": "noindex, noimageindex",
  "Content-Security-Policy": "default-src 'none'; sandbox",
  "Cross-Origin-Resource-Policy": "cross-origin",
});

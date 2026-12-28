import type { APIContext } from "astro";

import { requireUser } from "./accounts.ts";
import { isAdmin } from "./adminStats.ts";
import { hmacSha256Hex, sha256Hex } from "./authCore.ts";
import { shareKeys, UNDER_CHILD_SAFETY_SQL, UP_STATUSES } from "./sharesCore.ts";
import { workerEnv } from "./workerEnv.ts";

// A version without the R2 binding can't make or show links.
export const shareStore = () => (workerEnv().SHARES as R2Bucket | undefined) ?? null;

export interface ShareImages {
  id: string;
  parts?: number;
}

export const deleteShareImages = async (shares: ShareImages[]) => {
  const store = shareStore();
  const keys = shares.flatMap((share) => shareKeys(share.id, share.parts));
  for (let at = 0; store && at < keys.length; at += 1000) {
    await store.delete(keys.slice(at, at + 1000));
  }
};

// Marks links deleted and returns their ids and image counts, for the images to go after.
// Open reports stay, so a link deleted while under review still shows up.
// The row stays until it would have expired, so the page says it was
// deleted and the day's count still holds it.
export const deleteSharesSql = (where: string) =>
  `UPDATE shares SET status = 'deleted'
   WHERE ${where} AND status IN ${UP_STATUSES} AND NOT ${UNDER_CHILD_SAFETY_SQL} RETURNING id, parts`;

// For account deletion: every record of the account's links goes, except
// removals and links with open reports, which stay for review.
export const ERASE_SHARES_SQL = `DELETE FROM shares
  WHERE user_id = ? AND status <> 'removed' AND reports = 0 AND NOT ${UNDER_CHILD_SAFETY_SQL} RETURNING id, parts`;

// One person counts once per link. Keyed with a Worker secret when there is
// one, so the hash can't be reversed by trying every address.
export const reporterKey = async (visitor: string, shareId: string) => {
  const env = workerEnv();
  const secret = env.SHARE_REPORT_KEY ?? env.TURNSTILE_SECRET_KEY;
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
  return isAdmin(auth.userId, workerEnv().ADMIN_USER_IDS)
    ? auth
    : new Response(null, { status: 404 });
};

export const imageHeaders = (
  contentType: string,
  cache: string,
  corp: "cross-origin" | "same-origin" = "cross-origin"
) => ({
  "Content-Type": contentType === "image/jpeg" ? "image/jpeg" : "image/png",
  "Cache-Control": cache,
  "X-Content-Type-Options": "nosniff",
  "X-Robots-Tag": "noindex, noimageindex",
  "Content-Security-Policy": "default-src 'none'; sandbox",
  "Cross-Origin-Resource-Policy": corp,
});

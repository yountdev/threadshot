import type { APIContext } from "astro";
import { env } from "cloudflare:workers";

import { requireUser } from "./accounts";
import { isAdmin } from "./adminStats";
import { hmacSha256Hex, sha256Hex } from "./authCore";
import { shareKeys } from "./sharesCore";

// A version without the R2 binding can't make or show links.
export const shareStore = () => (env.SHARES as R2Bucket | undefined) ?? null;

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

export { deleteSharesSql, ERASE_SHARES_SQL } from "./sharesCore";

// One person counts once per link. Keyed with a Worker secret when there is
// one, so the hash can't be reversed by trying every address.
export const reporterKey = async (visitor: string, shareId: string) => {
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
  return isAdmin(auth.userId, env.ADMIN_USER_IDS)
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

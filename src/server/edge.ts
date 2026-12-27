import type { APIContext } from "astro";
import { env } from "cloudflare:workers";

export type LimitName =
  | "X_POST_LIMIT"
  | "X_REPLIES_LIMIT"
  | "REDDIT_API_LIMIT"
  | "ANIMATED_EXPORT_LIMIT"
  | "AUTH_LIMIT"
  | "HISTORY_LIMIT"
  | "HN_API_LIMIT"
  | "BSKY_API_LIMIT"
  | "MASTODON_API_LIMIT"
  | "MASTODON_LOOKUP_LIMIT"
  | "STATS_LIMIT"
  | "SHARE_LIMIT"
  | "SHARE_PART_LIMIT"
  | "REPORT_LIMIT"
  | "X_TRANSLATE_LIMIT"
  | "PHOTO_UPLOAD_LIMIT"
  | "EXPRESS_LIMIT"
  | "IMG_LIMIT"
  | "VIDEO_STORE_LIMIT"
  | "ACCOUNT_LIMIT";

// Cloudflare's rate limits only count in whole periods, set in wrangler.jsonc.
const LIMIT_PERIOD_SECONDS = 60;

// The client's IP address, or null when Astro can't tell it at all.
export const clientIpOf = (context: APIContext): string | null => {
  try {
    return context.clientAddress || null;
  } catch {
    return null;
  }
};

// Astro throws if it can't tell the address at all.
export const visitorOf = (context: APIContext) => clientIpOf(context) ?? "unknown";

// Seconds until the visitor may try again, or 0 when this request is allowed.
// A Worker version without the binding (an older preview) lets the request
// through unlimited. `key` replaces the IP, such as a signed-in user's id.
export const limitVisitor = async (name: LimitName, context: APIContext, key?: string) => {
  const limiter = env[name] as RateLimit | undefined;
  if (!limiter) {
    return 0;
  }
  const { success } = await limiter.limit({ key: key ?? visitorOf(context) });
  return success ? 0 : LIMIT_PERIOD_SECONDS;
};

// Keeps a response with an s-maxage at this Cloudflare data center for that
// long, so repeat requests never reach X or Reddit. The Cache API does nothing
// on *.workers.dev, only on a custom domain.
export const edgeCached = async (
  context: APIContext,
  load: () => Promise<Response>,
  cacheUrl = context.url.toString()
) => {
  const cache = caches.default;
  const key = new Request(cacheUrl);
  const hit = await cache.match(key);
  if (hit) {
    return new Response(hit.body, hit);
  }
  const response = await load();
  if (/\bs-maxage=\d+/.test(response.headers.get("Cache-Control") ?? "")) {
    context.locals.cfContext.waitUntil(cache.put(key, response.clone()));
  }
  return response;
};

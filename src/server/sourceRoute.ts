import type { APIContext, APIRoute } from "astro";

import type { LoadSource } from "../lib/statsEvent";
import { isAllowedClient } from "./clientAccess.ts";
import { edgeCached, type LimitName, limitVisitor } from "./edge.ts";
import { json, NOT_CACHED } from "./http.ts";
import { countLoad } from "./stats.ts";
import { UpstreamError } from "./upstream.ts";

// Cache headers for Cloudflare's Cache API (see edgeCached), which keys on
// s-maxage. Threads gain replies quickly, so they are kept for less time.
export const POST_CACHED = { "Cache-Control": "public, max-age=300, s-maxage=3600" };
export const THREAD_CACHED = { "Cache-Control": "public, max-age=120, s-maxage=600" };
export const NOT_FOUND_CACHE = { "Cache-Control": "public, max-age=60, s-maxage=60" };

const TOO_MANY_POSTS = "Too many posts loaded at once. Wait a minute and try again.";

interface Source<T> {
  parse: (params: URLSearchParams) => T | null;
  invalid: string;
  limit: LimitName | ((target: T) => LimitName);
  tooMany?: string;
  load: (target: T, context: APIContext) => Promise<unknown>;
  cacheKey: (target: T, url: URL) => string;
  cache: HeadersInit;
  errorCache?: Record<number, HeadersInit>;
  // The error for a failure that isn't an UpstreamError, instead of its own message.
  noAnswer?: string;
  stat?: LoadSource;
}

// Only requests the cache can't answer count toward the visitor's rate limit.
export const sourceRoute =
  <T>(source: Source<T>): APIRoute =>
  async (context) => {
    if (!isAllowedClient(context.request, context.url)) {
      return json({ error: "This endpoint is only for the Threadshot page." }, 403, NOT_CACHED);
    }
    const target = source.parse(context.url.searchParams);
    if (target === null) {
      return json({ error: source.invalid }, 400, NOT_CACHED);
    }
    const response = await edgeCached(
      context,
      () => load(source, target, context),
      source.cacheKey(target, context.url)
    );
    return source.stat ? countLoad(source.stat, response) : response;
  };

const load = async <T>(source: Source<T>, target: T, context: APIContext) => {
  const limit = typeof source.limit === "function" ? source.limit(target) : source.limit;
  const retryAfter = await limitVisitor(limit, context);
  if (retryAfter) {
    return json({ error: source.tooMany ?? TOO_MANY_POSTS }, 429, {
      ...NOT_CACHED,
      "Retry-After": String(retryAfter),
    });
  }
  try {
    return json(await source.load(target, context), 200, source.cache);
  } catch (error) {
    const isUpstream = error instanceof UpstreamError;
    const status = isUpstream ? error.status : 502;
    const message = isUpstream ? error.message : (source.noAnswer ?? (error as Error).message);
    return json({ error: message }, status, source.errorCache?.[status] ?? NOT_CACHED);
  }
};

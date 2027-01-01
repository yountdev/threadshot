import { fetchBskyThread, parseBskyParams } from "../../server/bsky";
import { NOT_FOUND_CACHE, sourceRoute, THREAD_CACHED } from "../../server/sourceRoute";

export const GET = sourceRoute({
  parse: parseBskyParams,
  invalid: "Invalid post link",
  limit: "BSKY_API_LIMIT",
  load: ({ actor, rkey }) => fetchBskyThread(actor, rkey),
  cacheKey: ({ actor, rkey }, url) =>
    `${url.origin}/api/bsky?actor=${encodeURIComponent(actor.toLowerCase())}&rkey=${encodeURIComponent(rkey)}`,
  cache: THREAD_CACHED,
  errorCache: { 403: NOT_FOUND_CACHE, 404: NOT_FOUND_CACHE },
  noAnswer: "Bluesky did not answer. Try again in a moment.",
  stat: "bsky",
});

import { BSKY_ACTOR, BSKY_RKEY, fetchBskyThread } from "../../server/bsky";
import { NOT_FOUND_CACHE, sourceRoute, THREAD_CACHED } from "../../server/sourceRoute";

export const GET = sourceRoute({
  parse: (params) => {
    const actor = params.get("actor") ?? "";
    const rkey = params.get("rkey") ?? "";
    return BSKY_ACTOR.test(actor) && BSKY_RKEY.test(rkey) ? { actor, rkey } : null;
  },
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

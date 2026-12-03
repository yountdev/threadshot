import type { APIContext, APIRoute } from "astro";

import { BSKY_ACTOR, BSKY_RKEY, fetchBskyThread } from "../../server/bsky";
import { edgeCached } from "../../server/edge";
import { json, NOT_CACHED } from "../../server/http";
import { countLoad } from "../../server/stats";
import { UpstreamError } from "../../server/upstream";
import { NOT_FOUND_CACHE, refuseXClient, refuseXRateLimit } from "../../server/xApi";

// Replies come in quickly, so a thread is kept in Cloudflare's cache for ten
// minutes, as a Hacker News thread is.
const CACHED = { "Cache-Control": "public, max-age=120, s-maxage=600" };

export const GET: APIRoute = async (context) => {
  const refused = refuseXClient(context);
  if (refused) {
    return refused;
  }

  const actor = context.url.searchParams.get("actor") ?? "";
  const rkey = context.url.searchParams.get("rkey") ?? "";
  if (!BSKY_ACTOR.test(actor) || !BSKY_RKEY.test(rkey)) {
    return json({ error: "Invalid post link" }, 400, NOT_CACHED);
  }
  return countLoad("bsky", await edgeCached(context, () => load(actor, rkey, context)));
};

// Only requests the cache can't answer count toward the visitor's limit.
const load = async (actor: string, rkey: string, context: APIContext) => {
  const refused = await refuseXRateLimit(
    context,
    "BSKY_API_LIMIT",
    "Too many posts loaded at once. Wait a minute and try again."
  );
  if (refused) {
    return refused;
  }

  try {
    return json(await fetchBskyThread(actor, rkey), 200, CACHED);
  } catch (error) {
    const status = error instanceof UpstreamError ? error.status : 502;
    return json(
      { error: status === 502 ? "Bluesky did not answer. Try again in a moment." : (error as Error).message },
      status,
      status === 404 || status === 403 ? NOT_FOUND_CACHE : NOT_CACHED
    );
  }
};

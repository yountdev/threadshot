import type { APIContext, APIRoute } from "astro";

import { edgeCached } from "../../server/edge";
import { json, NOT_CACHED } from "../../server/http";
import { countLoad } from "../../server/stats";
import { fetchHnThread, HN_ITEM_ID } from "../../server/hn";
import { UpstreamError } from "../../server/upstream";
import { NOT_FOUND_CACHE, refuseXClient, refuseXRateLimit } from "../../server/xApi";

// Threads on Hacker News grow faster than posts on X, so a thread is kept in
// Cloudflare's cache for ten minutes rather than an hour.
const CACHED = { "Cache-Control": "public, max-age=120, s-maxage=600" };

export const GET: APIRoute = async (context) => {
  const refused = refuseXClient(context);
  if (refused) {
    return refused;
  }

  const id = context.url.searchParams.get("id") ?? "";
  if (!HN_ITEM_ID.test(id)) {
    return json({ error: "Invalid item id" }, 400, NOT_CACHED);
  }

  return countLoad("hn", await edgeCached(context, () => load(Number(id), context)));
};

// Only requests the cache can't answer count toward the visitor's limit.
const load = async (id: number, context: APIContext) => {
  const refused = await refuseXRateLimit(
    context,
    "HN_API_LIMIT",
    "Too many posts loaded at once. Wait a minute and try again."
  );
  if (refused) {
    return refused;
  }

  try {
    return json(await fetchHnThread(id), 200, CACHED);
  } catch (error) {
    const status = error instanceof UpstreamError ? error.status : 502;
    return json(
      { error: status === 502 ? "Hacker News did not answer. Try again in a moment." : (error as Error).message },
      status,
      status === 404 ? NOT_FOUND_CACHE : NOT_CACHED
    );
  }
};

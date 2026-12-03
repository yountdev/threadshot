import type { APIContext, APIRoute } from "astro";

import { isKnownMastodonHost, parseMastodonParam, type MastodonRef } from "../../lib/mastodon";
import { edgeCached } from "../../server/edge";
import { json, NOT_CACHED } from "../../server/http";
import { countLoad } from "../../server/stats";
import { fetchMastodonThread, rememberMediaHosts, type Verdicts } from "../../server/mastodon";
import { UpstreamError } from "../../server/upstream";
import { NOT_FOUND_CACHE, refuseXClient, refuseXRateLimit } from "../../server/xApi";

// Replies keep coming, so a thread is kept for ten minutes, as on HN.
const CACHED = { "Cache-Control": "public, max-age=120, s-maxage=600" };
// "Not a Mastodon server" is kept as long as the verdict behind it.
const NOT_MASTODON_CACHE = { "Cache-Control": "public, max-age=600, s-maxage=3600" };

export const GET: APIRoute = async (context) => {
  const refused = refuseXClient(context);
  if (refused) {
    return refused;
  }

  const ref = parseMastodonParam(context.url.searchParams.get("post"));
  if (!ref) {
    return json({ error: "That isn't a link to a post." }, 400, NOT_CACHED);
  }

  return countLoad("mastodon", await edgeCached(context, () => load(ref, context)));
};

const verdictsFor = (context: APIContext): Verdicts => ({
  cache: typeof caches === "undefined" ? null : caches.default,
  origin: context.url.origin,
});

// Only requests the cache can't answer count toward the visitor's limit, and
// hosts off the known list have a tighter one.
const load = async (ref: MastodonRef, context: APIContext) => {
  const refused = await refuseXRateLimit(
    context,
    isKnownMastodonHost(ref.host) ? "MASTODON_API_LIMIT" : "MASTODON_LOOKUP_LIMIT",
    "Too many posts loaded at once. Wait a minute and try again."
  );
  if (refused) {
    return refused;
  }

  const verdicts = verdictsFor(context);
  try {
    const thread = await fetchMastodonThread(ref, verdicts);
    // Before answering, so the pictures it asks for next are allowed.
    await rememberMediaHosts(thread, verdicts);
    return json(thread, 200, CACHED);
  } catch (error) {
    const status = error instanceof UpstreamError ? error.status : 502;
    const message = error instanceof UpstreamError ? error.message : "That server did not answer. Try again in a moment.";
    const headers =
      status === 422 ? NOT_MASTODON_CACHE : status === 404 ? NOT_FOUND_CACHE : NOT_CACHED;
    return json({ error: message }, status, headers);
  }
};

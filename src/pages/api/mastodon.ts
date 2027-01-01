import type { APIContext } from "astro";

import { env } from "cloudflare:workers";

import { isKnownMastodonHost, parseMastodonParam, type MastodonRef } from "../../lib/mastodon";
import { fetchMastodonThread, signMastodonMedia, type Verdicts } from "../../server/mastodon";
import { NOT_FOUND_CACHE, sourceRoute, THREAD_CACHED } from "../../server/sourceRoute";

// "Not a Mastodon server" is kept as long as the verdict behind it.
const NOT_MASTODON_CACHE = { "Cache-Control": "public, max-age=600, s-maxage=3600" };

const verdictsFor = (context: APIContext): Verdicts => ({
  cache: typeof caches === "undefined" ? null : caches.default,
  origin: context.url.origin,
});

const load = async (ref: MastodonRef, context: APIContext) => {
  const verdicts = verdictsFor(context);
  const thread = await fetchMastodonThread(ref, verdicts);
  return signMastodonMedia(thread, {
    key: env.MEDIA_SIGNING_KEY,
    ownHost: context.url.hostname,
  });
};

// Hosts off the known list have a tighter limit.
export const GET = sourceRoute({
  parse: (params) => parseMastodonParam(params.get("post")),
  invalid: "That isn't a link to a post.",
  limit: (ref) => (isKnownMastodonHost(ref.host) ? "MASTODON_API_LIMIT" : "MASTODON_LOOKUP_LIMIT"),
  load,
  cacheKey: (ref, url) =>
    `${url.origin}/api/mastodon?host=${encodeURIComponent(ref.host)}&id=${encodeURIComponent(ref.id)}`,
  cache: THREAD_CACHED,
  errorCache: { 404: NOT_FOUND_CACHE, 422: NOT_MASTODON_CACHE },
  noAnswer: "That server did not answer. Try again in a moment.",
  stat: "mastodon",
});

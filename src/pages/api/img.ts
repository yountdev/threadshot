import type { APIContext, APIRoute } from "astro";
import { env } from "cloudflare:workers";

import { visitorOf } from "../../server/edge";
import {
  allowedImageType,
  httpsTarget,
  MAX_IMAGE_BYTES,
  maxBytesFor,
  parseMediaTarget,
  readLimitedBody,
} from "../../server/img";
import {
  bufferResponse,
  CACHE_HEADER,
  mediaKey,
  objectResponse,
  storeUpstream,
} from "../../server/mediaCache";
import { isMastodonMediaHost } from "../../server/mastodon";
import { createRateLimit } from "../../server/rateLimit";
import { USER_AGENT } from "../../server/reddit";

// Same-origin proxy so modern-screenshot can read Reddit- and X-hosted images
// (CORS). A person loading a thread fans out a handful of these; scrapers do not.
const isLimited = createRateLimit({ limit: 60, windowMs: 60_000 });

const NOT_CACHED = { "Cache-Control": "no-store" };

export const GET: APIRoute = async (context) => {
  const { url } = context;

  const retryAfter = isLimited(visitorOf(context));
  if (retryAfter) {
    return new Response("Too many images loaded at once. Wait a minute and try again.", {
      status: 429,
      headers: { ...NOT_CACHED, "Retry-After": String(retryAfter) },
    });
  }

  const raw = url.searchParams.get("u") ?? "";
  // Mastodon servers each host their own pictures, so a host seen in a thread
  // /api/mastodon loaded here is allowed too.
  let target = parseMediaTarget(raw);
  const other = target ? null : httpsTarget(raw);
  if (
    other &&
    (await isMastodonMediaHost(other.hostname, {
      cache: typeof caches === "undefined" ? null : caches.default,
      origin: url.origin,
    }))
  ) {
    target = other;
  }
  if (!target) {
    return new Response("Host not allowed", { status: 400 });
  }

  return serve(context, target);
};

const serve = async (context: APIContext, target: URL) => {
  const { request, url } = context;
  const wantsRange = request.headers.has("range");
  const cache = caches.default;
  // The Cache API answers a Range request from a whole stored reply.
  const edgeKey = new Request(url.toString(), { headers: wantsRange ? { range: request.headers.get("range") ?? "" } : {} });
  const edgeHit = await cache.match(edgeKey);
  if (edgeHit) {
    const response = new Response(edgeHit.body, edgeHit);
    response.headers.set(CACHE_HEADER, "edge");
    return response;
  }

  const store = env.MEDIA as R2Bucket | undefined;
  const key = await mediaKey(target.href);
  const remember = (response: Response) => {
    if (!wantsRange && response.status === 200) {
      context.locals.cfContext.waitUntil(cache.put(new Request(url.toString()), response.clone()));
    }
    return response;
  };

  if (store) {
    const stored = await store.get(key, { range: request.headers }).catch(() => null);
    if (stored) {
      return remember(objectResponse(stored, wantsRange, "r2"));
    }
  }

  // Workers have no "error" redirect mode; a redirect is not ok, so it fails.
  const upstream = await fetch(target, {
    redirect: "manual",
    headers: { "User-Agent": USER_AGENT },
  }).catch(() => null);
  const type = upstream
    ? allowedImageType(upstream.headers.get("content-type") ?? "", target.hostname)
    : null;
  if (!upstream?.ok || !type) {
    return new Response("Upstream media unavailable", { status: 502 });
  }
  const maxBytes = maxBytesFor(type);

  if (store) {
    const saved = await storeUpstream(store, key, upstream, type, maxBytes, () =>
      readLimitedBody(upstream, MAX_IMAGE_BYTES)
    ).catch(() => false);
    const stored = saved ? await store.get(key, { range: request.headers }).catch(() => null) : null;
    if (stored) {
      return remember(objectResponse(stored, wantsRange, "miss"));
    }
    return new Response("Upstream media too large", { status: 502 });
  }

  const bytes = await readLimitedBody(upstream, Math.min(maxBytes, MAX_IMAGE_BYTES * 3));
  if (!bytes) {
    return new Response("Upstream media too large", { status: 502 });
  }
  return remember(bufferResponse(bytes, type, "miss"));
};

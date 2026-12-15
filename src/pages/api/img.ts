import type { APIContext, APIRoute } from "astro";

import { env } from "cloudflare:workers";

import { limitVisitor } from "../../server/edge";
import {
  ALLOWED_VIDEO_HOST,
  allowedImageType,
  httpsTarget,
  MAX_IMAGE_BYTES,
  maxBytesFor,
  parseMediaTarget,
  readLimitedBody,
  REDDIT_VIDEO_PROXY_HOST,
} from "../../server/img";
import { isMastodonMediaUrl } from "../../server/mastodon";
import {
  bufferResponse,
  CACHE_HEADER,
  mediaKey,
  objectResponse,
  storeUpstream,
} from "../../server/mediaCache";
import { USER_AGENT } from "../../server/reddit";

const TIMEOUT_MS = 10_000;
// Videos stream into R2 while they download, so they get longer.
const VIDEO_TIMEOUT_MS = 60_000;
const NOT_CACHED = { "Cache-Control": "no-store" };

const isAllowedImageClient = (request: Request, url: URL): boolean => {
  const site = request.headers.get("sec-fetch-site");
  if (site === "cross-site" || site === "same-site") {
    return false;
  }
  if (site === "same-origin") {
    return true;
  }
  if (request.headers.get("origin") === url.origin) {
    return true;
  }
  const referer = request.headers.get("referer");
  if (!referer) {
    return false;
  }
  try {
    return new URL(referer).origin === url.origin;
  } catch {
    return false;
  }
};

export const GET: APIRoute = async (context) => {
  const { request, url } = context;
  if (!isAllowedImageClient(request, url)) {
    return new Response("This endpoint is only for the Threadshot page.", {
      status: 403,
      headers: NOT_CACHED,
    });
  }

  const raw = url.searchParams.get("u") ?? "";
  // Mastodon servers each host their own pictures, so exact URLs seen in a
  // thread /api/mastodon loaded are allowed too.
  let target = parseMediaTarget(raw);
  const other = target ? null : httpsTarget(raw);
  if (
    other &&
    (await isMastodonMediaUrl(other, {
      cache: typeof caches === "undefined" ? null : caches.default,
      origin: url.origin,
    }))
  ) {
    target = other;
  }
  if (!target) {
    return new Response("Host not allowed", { status: 400, headers: NOT_CACHED });
  }

  return serve(context, target);
};

const serve = async (context: APIContext, target: URL) => {
  const { request, url } = context;
  const wantsRange = request.headers.has("range");
  const cache = caches.default;
  const cacheUrl = `${url.origin}${url.pathname}?u=${encodeURIComponent(target.href)}`;
  // The Cache API answers a Range request from a whole stored reply.
  const range = request.headers.get("range");
  const edgeHit = await cache.match(new Request(cacheUrl, { headers: range ? { range } : {} }));
  if (edgeHit) {
    const response = new Response(edgeHit.body, edgeHit);
    response.headers.set(CACHE_HEADER, "edge");
    return response;
  }

  const store = env.MEDIA as R2Bucket | undefined;
  const key = await mediaKey(target.href);
  const remember = (response: Response) => {
    if (!wantsRange && response.status === 200) {
      context.locals.cfContext.waitUntil(cache.put(new Request(cacheUrl), response.clone()));
    }
    return response;
  };

  if (store) {
    const stored = await store.get(key, { range: request.headers }).catch(() => null);
    if (stored) {
      return remember(objectResponse(stored, wantsRange, "r2"));
    }
  }

  const retryAfter = await limitVisitor("IMG_LIMIT", context);
  if (retryAfter) {
    return new Response("Too many images loaded at once. Wait a minute and try again.", {
      status: 429,
      headers: { ...NOT_CACHED, "Retry-After": String(retryAfter) },
    });
  }

  // Workers have no "error" redirect mode; a redirect is not ok, so it fails.
  const isVideoHost = ALLOWED_VIDEO_HOST.test(target.hostname);
  const upstream = await fetch(target, {
    redirect: "manual",
    headers: { "User-Agent": USER_AGENT },
    signal: AbortSignal.timeout(isVideoHost ? VIDEO_TIMEOUT_MS : TIMEOUT_MS),
  }).catch(() => null);
  const type = upstream
    ? allowedImageType(upstream.headers.get("content-type") ?? "", {
        allowVideo: REDDIT_VIDEO_PROXY_HOST.test(target.hostname),
        host: target.hostname,
      })
    : null;
  if (!upstream?.ok || !type) {
    return new Response("Upstream media unavailable", { status: 502, headers: NOT_CACHED });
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
    return new Response("Upstream media too large", { status: 502, headers: NOT_CACHED });
  }

  const bytes = await readLimitedBody(upstream, Math.min(maxBytes, MAX_IMAGE_BYTES * 3)).catch(() => null);
  if (!bytes) {
    return new Response("Upstream media too large", { status: 502, headers: NOT_CACHED });
  }
  return remember(bufferResponse(bytes, type, "miss"));
};

import type { APIContext, APIRoute } from "astro";

import { env } from "cloudflare:workers";

import { limitVisitor } from "../../server/edge";
import {
  ALLOWED_VIDEO_HOST,
  allowedImageType,
  fetchUpstreamWithRedirects,
  MAX_IMAGE_BYTES,
  maxBytesFor,
  parseMediaTarget,
  readLimitedBody,
  REDDIT_VIDEO_PROXY_HOST,
  verifySignedMediaParams,
} from "../../server/img";
import {
  baseHeaders,
  bufferResponse,
  type ByteRange,
  CACHE_HEADER,
  declaredLength,
  limitedStream,
  mediaKey,
  objectResponse,
  parseRange,
  resolveRange,
  storeUpstream,
  unsatisfiableResponse,
} from "../../server/mediaCache";
import { USER_AGENT } from "../../server/reddit";

const TIMEOUT_MS = 10_000;
// Whole videos take longer to download.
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
  // Mastodon servers each host their own media, so /api/mastodon signs
  // approved URLs with an HMAC token verified here without edge-cache state.
  let target = parseMediaTarget(raw);
  let isSignedVideo = false;
  if (!target) {
    const verified = await verifySignedMediaParams(url.searchParams, {
      key: env.MEDIA_SIGNING_KEY,
      ownHost: url.hostname,
    });
    if (verified) {
      target = verified.target;
      isSignedVideo = verified.kind === "video";
    }
  }
  if (!target) {
    return new Response("Host not allowed", { status: 400, headers: NOT_CACHED });
  }

  return serve(context, target, isSignedVideo);
};

// Misses this isolate is already storing, and edge copies it is filling, so
// parallel requests for one video don't each download it.
const storing = new Map<string, Promise<unknown>>();
const filling = new Set<string>();

const serve = async (context: APIContext, target: URL, isSignedVideo: boolean) => {
  const { request, url } = context;
  const waitUntil = (promise: Promise<unknown>) => context.locals.cfContext.waitUntil(promise);
  const rangeHeader = request.headers.get("range");
  const range = parseRange(rangeHeader);
  const cache = typeof caches === "undefined" ? null : caches.default;
  // Cache keys depend only on the canonical target URL, stripping token params.
  const cacheUrl = `${url.origin}${url.pathname}?u=${encodeURIComponent(target.href)}`;
  // The Cache API answers a Range request from a whole stored reply.
  const edgeHit = cache
    ? await cache.match(
        new Request(cacheUrl, { headers: range && rangeHeader ? { range: rangeHeader } : {} })
      )
    : undefined;
  if (edgeHit) {
    const response = new Response(edgeHit.body, edgeHit);
    response.headers.set(CACHE_HEADER, "edge");
    return response;
  }

  const store = env.MEDIA as R2Bucket | undefined;
  const key = await mediaKey(target.href);

  if (store) {
    const stored = await readStored(store, key, range);
    if (stored) {
      if (stored.status !== 416 && cache && !filling.has(cacheUrl)) {
        filling.add(cacheUrl);
        waitUntil(fillEdge(store, key, cacheUrl, cache).finally(() => filling.delete(cacheUrl)));
      }
      return stored;
    }
  }

  const retryAfter = await limitVisitor("IMG_LIMIT", context);
  if (retryAfter) {
    return tooMany(retryAfter);
  }

  const isVideoTarget = ALLOWED_VIDEO_HOST.test(target.hostname) || isSignedVideo;
  const supportsRange = isVideoTarget || REDDIT_VIDEO_PROXY_HOST.test(target.hostname);
  const upstream = await fetchUpstream(
    target,
    isVideoTarget,
    supportsRange && range ? rangeHeader : null,
    url.hostname
  );
  const type = upstream ? typeOf(upstream, target, isSignedVideo) : null;
  if (!upstream?.ok || !type) {
    await upstream?.body?.cancel().catch(() => undefined);
    return new Response("Upstream media unavailable", { status: 502, headers: NOT_CACHED });
  }
  const maxBytes = maxBytesFor(type, target.hostname, isSignedVideo);

  // Pictures are small: read once, answer, and store in the background.
  if (maxBytes === MAX_IMAGE_BYTES) {
    const bytes = await readLimitedBody(upstream, MAX_IMAGE_BYTES).catch(() => null);
    if (!bytes || bytes.byteLength === 0) {
      return new Response("Upstream media unavailable", { status: 502, headers: NOT_CACHED });
    }
    // A ranged reply is only part of the file, so it isn't kept.
    if (upstream.status === 206) {
      return passThrough(upstream, bytes, type);
    }
    if (store) {
      waitUntil(store.put(key, bytes, { httpMetadata: { contentType: type } }).catch(() => undefined));
    }
    const response = bufferResponse(bytes, type, "miss");
    if (cache) {
      waitUntil(cache.put(new Request(cacheUrl), response.clone()).catch(() => undefined));
    }
    return response;
  }

  // Videos stream straight to the browser, so the first bytes come quickly
  // and a ranged request gets just its range. A separate download fills R2.
  const declared = declaredLength(upstream.headers);
  if (declared !== null && (declared === 0 || declared > maxBytes)) {
    await upstream.body?.cancel().catch(() => undefined);
    return new Response("Upstream media too large", { status: 502, headers: NOT_CACHED });
  }
  if (store && !storing.has(key) && !(await limitVisitor("VIDEO_STORE_LIMIT", context))) {
    const job = storeVideo(store, key, target, maxBytes, isSignedVideo, url.hostname).finally(() =>
      storing.delete(key)
    );
    storing.set(key, job);
    waitUntil(job);
  }
  return passThrough(upstream, null, type, maxBytes);
};

const tooMany = (retryAfter: number) =>
  new Response("Too many images loaded at once. Wait a minute and try again.", {
    status: 429,
    headers: { ...NOT_CACHED, "Retry-After": String(retryAfter) },
  });

const fetchUpstream = (
  target: URL,
  isVideoTarget: boolean,
  range: string | null,
  ownHost: string
) =>
  fetchUpstreamWithRedirects(target, {
    headers: { "User-Agent": USER_AGENT, ...(range ? { Range: range } : {}) },
    timeoutMs: isVideoTarget ? VIDEO_TIMEOUT_MS : TIMEOUT_MS,
    ownHost,
  });

const typeOf = (upstream: Response, target: URL, isSignedVideo: boolean) =>
  allowedImageType(upstream.headers.get("content-type") ?? "", {
    allowVideo: REDDIT_VIDEO_PROXY_HOST.test(target.hostname) || isSignedVideo,
    host: target.hostname,
  });

// A stored copy, its range, or 416 for a range past its end. When R2 throws
// on a range, the range is clamped to the object's size and read again, never
// treated as a miss, which would download the file again.
const readStored = async (store: R2Bucket, key: string, range: ByteRange | null) => {
  try {
    const object = await store.get(key, range ? { range } : undefined);
    return object ? objectResponse(object, range, "r2") : null;
  } catch {
    const head = await store.head(key).catch(() => null);
    if (!head || !range) {
      return null;
    }
    const size = head.size ?? 0;
    const clamped = resolveRange(range, size);
    if (clamped === "unsatisfiable") {
      return unsatisfiableResponse(size);
    }
    const object = await store.get(key, { range: clamped }).catch(() => null);
    return object ? objectResponse(object, clamped, "r2") : null;
  }
};

// Copies a stored object into this data center's cache with its own read, so
// a slow browser never holds a second copy of the stream in memory.
const fillEdge = async (store: R2Bucket, key: string, cacheUrl: string, cache: Cache) => {
  const object = await store.get(key).catch(() => null);
  if (object) {
    await cache.put(new Request(cacheUrl), objectResponse(object, null, "r2")).catch(() => undefined);
  }
};

const storeVideo = async (
  store: R2Bucket,
  key: string,
  target: URL,
  maxBytes: number,
  isSignedVideo: boolean,
  ownHost: string
) => {
  const upstream = await fetchUpstream(target, true, null, ownHost);
  const type = upstream ? typeOf(upstream, target, isSignedVideo) : null;
  if (!upstream?.ok || upstream.status !== 200 || !type) {
    await upstream?.body?.cancel().catch(() => undefined);
    return false;
  }
  return storeUpstream(store, key, upstream, type, maxBytes, () =>
    readLimitedBody(upstream, Math.min(maxBytes, MAX_IMAGE_BYTES))
  ).catch(() => false);
};

// An upstream reply as ours, keeping its status and range.
const passThrough = (upstream: Response, bytes: ArrayBuffer | null, type: string, maxBytes = MAX_IMAGE_BYTES) => {
  const headers = new Headers(baseHeaders(type, "miss"));
  const upstreamRange = upstream.headers.get("content-range");
  if (upstream.status === 206 && upstreamRange) {
    headers.set("Content-Range", upstreamRange);
  }
  if (bytes) {
    headers.set("Content-Length", String(bytes.byteLength));
    return new Response(bytes, { status: upstream.status, headers });
  }
  const declared = declaredLength(upstream.headers);
  if (declared !== null) {
    headers.set("Content-Length", String(declared));
  }
  const body = upstream.body ? limitedStream(upstream.body, maxBytes) : null;
  return new Response(body, { status: upstream.status, headers });
};

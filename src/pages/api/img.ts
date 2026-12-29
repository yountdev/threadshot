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
  baseHeaders,
  bufferResponse,
  type ByteRange,
  CACHE_HEADER,
  createMediaBudgetGuard,
  declaredLength,
  limitedStream,
  mediaKey,
  objectResponse,
  parseRange,
  resolveRange,
  storeImageIfAllowed,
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

// Misses this isolate is already storing, and edge copies it is filling, so
// parallel requests for one video don't each download it.
const storing = new Map<string, Promise<unknown>>();
const filling = new Set<string>();
const mediaBudget = createMediaBudgetGuard();

const serve = async (context: APIContext, target: URL) => {
  const { request, url } = context;
  const waitUntil = (promise: Promise<unknown>) => context.locals.cfContext.waitUntil(promise);
  const rangeHeader = request.headers.get("range");
  const range = parseRange(rangeHeader);
  const cache = caches.default;
  const cacheUrl = `${url.origin}${url.pathname}?u=${encodeURIComponent(target.href)}`;
  // The Cache API answers a Range request from a whole stored reply.
  const edgeHit = await cache.match(
    new Request(cacheUrl, { headers: range && rangeHeader ? { range: rangeHeader } : {} })
  );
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
      if (stored.status !== 416 && !filling.has(cacheUrl)) {
        filling.add(cacheUrl);
        waitUntil(fillEdge(store, key, cacheUrl).finally(() => filling.delete(cacheUrl)));
      }
      return stored;
    }
  }

  const retryAfter = await limitVisitor("IMG_LIMIT", context);
  if (retryAfter) {
    return tooMany(retryAfter);
  }

  const isVideoHost = ALLOWED_VIDEO_HOST.test(target.hostname);
  const upstream = await fetchUpstream(target, isVideoHost, isVideoHost && range ? rangeHeader : null);
  const type = upstream ? typeOf(upstream, target) : null;
  if (!upstream?.ok || !type) {
    await upstream?.body?.cancel().catch(() => undefined);
    return new Response("Upstream media unavailable", { status: 502, headers: NOT_CACHED });
  }
  const maxBytes = maxBytesFor(type, target.hostname);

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
      waitUntil(
        storeImageIfAllowed({
          store,
          key,
          bytes,
          type,
          isRateLimited: async () => Boolean(await limitVisitor("IMG_STORE_LIMIT", context)),
          budgetGuard: mediaBudget,
        }).catch(() => false)
      );
    }
    const response = bufferResponse(bytes, type, "miss");
    waitUntil(cache.put(new Request(cacheUrl), response.clone()).catch(() => undefined));
    return response;
  }

  // Videos stream straight to the browser, so the first bytes come quickly
  // and a ranged request gets just its range. A separate download fills R2.
  const declared = declaredLength(upstream.headers);
  if (declared !== null && (declared === 0 || declared > maxBytes)) {
    await upstream.body?.cancel().catch(() => undefined);
    return new Response("Upstream media too large", { status: 502, headers: NOT_CACHED });
  }
  if (
    store &&
    !storing.has(key) &&
    !(await limitVisitor("VIDEO_STORE_LIMIT", context)) &&
    (await mediaBudget.canStore(store, declared ?? MAX_IMAGE_BYTES))
  ) {
    const job = storeVideo(store, key, target, maxBytes)
      .then((stored) => {
        if (stored && declared !== null) {
          mediaBudget.recordWrite(declared);
        }
        return stored;
      })
      .finally(() => storing.delete(key));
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

// Workers have no "error" redirect mode; a redirect is not ok, so it fails.
const fetchUpstream = (target: URL, isVideoHost: boolean, range: string | null) =>
  fetch(target, {
    redirect: "manual",
    headers: { "User-Agent": USER_AGENT, ...(range ? { Range: range } : {}) },
    signal: AbortSignal.timeout(isVideoHost ? VIDEO_TIMEOUT_MS : TIMEOUT_MS),
  }).catch(() => null);

const typeOf = (upstream: Response, target: URL) =>
  allowedImageType(upstream.headers.get("content-type") ?? "", {
    allowVideo: REDDIT_VIDEO_PROXY_HOST.test(target.hostname),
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
const fillEdge = async (store: R2Bucket, key: string, cacheUrl: string) => {
  const object = await store.get(key).catch(() => null);
  if (object) {
    await caches.default.put(new Request(cacheUrl), objectResponse(object, null, "r2")).catch(() => undefined);
  }
};

const storeVideo = async (store: R2Bucket, key: string, target: URL, maxBytes: number) => {
  const upstream = await fetchUpstream(target, true, null);
  const type = upstream ? typeOf(upstream, target) : null;
  if (!upstream?.ok || upstream.status !== 200 || !type) {
    await upstream?.body?.cancel().catch(() => undefined);
    return false;
  }
  return storeUpstream(store, key, upstream, type, maxBytes, () => readLimitedBody(upstream, MAX_IMAGE_BYTES)).catch(
    () => false
  );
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
  const body = upstream.body && (declared === null ? limitedStream(upstream.body, maxBytes) : upstream.body);
  return new Response(body, { status: upstream.status, headers });
};

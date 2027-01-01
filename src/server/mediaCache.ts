// Pictures, GIFs and videos fetched through /api/img are kept in R2, so a
// repeat request anywhere is served from there instead of X or Reddit. The
// Cache API sits in front, per data center. Pure helpers stay at the top so
// node tests can import them.

import { sha256Hex } from "./authCore.ts";
import { readLimitedBody } from "./img.ts";

export const CACHE_HEADER = "X-Threadshot-Cache";
export type CacheState = "edge" | "r2" | "miss";

// The bucket's lifecycle rule deletes media/ after 30 days.
export const mediaKey = async (url: string) => `media/${await sha256Hex(url)}`;

export const MEDIA_CACHE_CONTROL = "public, max-age=86400, s-maxage=86400";

// Soft R2 storage budget for MEDIA (1 GiB of the shared 10 GiB R2 free tier,
// leaving room for SHARES and THUMBNAILS).
export const MEDIA_STORAGE_BUDGET = 1024 * 1024 * 1024;
const MEDIA_BUDGET_TTL_MS = 5 * 60 * 1000;
const MEDIA_BUDGET_MAX_PAGES = 20;

export interface MediaBudgetGuard {
  canStore(store: Pick<R2Bucket, "list">, incomingBytes: number, now?: number): Promise<boolean>;
  recordWrite(bytes: number): void;
  reset(): void;
}

export const createMediaBudgetGuard = ({
  budget = MEDIA_STORAGE_BUDGET,
  ttlMs = MEDIA_BUDGET_TTL_MS,
  maxPages = MEDIA_BUDGET_MAX_PAGES,
}: {
  budget?: number;
  ttlMs?: number;
  maxPages?: number;
} = {}): MediaBudgetGuard => {
  let usedBytes: number | null = null;
  let measuredAt = 0;
  let inFlight: Promise<number | null> | null = null;

  const measure = async (store: Pick<R2Bucket, "list">): Promise<number | null> => {
    try {
      let total = 0;
      let cursor: string | undefined;
      for (let page = 0; page < maxPages; page += 1) {
        const listed = await store.list({ prefix: "media/", cursor, limit: 1000 });
        for (const object of listed.objects) {
          total += object.size ?? 0;
          if (total > budget) {
            return total;
          }
        }
        if (!listed.truncated || !listed.cursor) {
          return total;
        }
        cursor = listed.cursor;
      }
      // Still truncated after the page cap: fail closed to protect the bucket.
      return budget + 1;
    } catch {
      return null;
    }
  };

  return {
    async canStore(store, incomingBytes, now = Date.now()) {
      if (incomingBytes <= 0 || incomingBytes > budget) {
        return false;
      }
      if (usedBytes === null || now - measuredAt >= ttlMs) {
        inFlight ??= measure(store).finally(() => {
          inFlight = null;
        });
        const measured = await inFlight;
        if (measured === null) {
          return false;
        }
        usedBytes = measured;
        measuredAt = now;
      }
      return usedBytes + incomingBytes <= budget;
    },
    recordWrite(bytes) {
      if (usedBytes !== null && bytes > 0) {
        usedBytes += bytes;
      }
    },
    reset() {
      usedBytes = null;
      measuredAt = 0;
      inFlight = null;
    },
  };
};

// Best-effort gated image write to R2 MEDIA: skips store.put whenever the
// per-visitor write cap or soft R2 storage budget trips.
export const storeImageIfAllowed = async ({
  store,
  key,
  bytes,
  type,
  isRateLimited,
  budgetGuard,
  now,
}: {
  store: Pick<R2Bucket, "list" | "put">;
  key: string;
  bytes: ArrayBuffer;
  type: string;
  isRateLimited: () => Promise<boolean>;
  budgetGuard: MediaBudgetGuard;
  now?: number;
}): Promise<boolean> => {
  if (await isRateLimited()) {
    return false;
  }
  if (!(await budgetGuard.canStore(store, bytes.byteLength, now))) {
    return false;
  }
  const put = await store.put(key, bytes, { httpMetadata: { contentType: type } });
  if (put === null) {
    return false;
  }
  budgetGuard.recordWrite(put?.size ?? bytes.byteLength);
  return true;
};

// Best-effort gated video write to R2 MEDIA: avoids trusting a 206 range's
// Content-Length, verifies the full 200 response's size before storing, and
// records the actual bytes written for both known-length and lengthless replies.
export const storeVideoIfAllowed = async ({
  store,
  key,
  playback,
  maxBytes,
  isRateLimited,
  budgetGuard,
  fetchFull,
  typeOf,
  fallback,
  now,
}: {
  store: Pick<R2Bucket, "list" | "put">;
  key: string;
  playback: Pick<Response, "status" | "headers">;
  maxBytes: number;
  isRateLimited: () => Promise<boolean>;
  budgetGuard: MediaBudgetGuard;
  fetchFull: () => Promise<Response | null>;
  typeOf: (response: Response) => string | null;
  fallback: (response: Response) => Promise<ArrayBuffer | null>;
  now?: number;
}): Promise<boolean> => {
  if (await isRateLimited()) {
    return false;
  }
  const playbackLength = playback.status === 200 ? declaredLength(playback.headers) : null;
  if (!(await budgetGuard.canStore(store, playbackLength ?? 1, now))) {
    return false;
  }
  const full = await fetchFull();
  const type = full ? typeOf(full) : null;
  if (!full?.ok || full.status !== 200 || !type) {
    await full?.body?.cancel().catch(() => undefined);
    return false;
  }
  return storeUpstream(store, key, full, type, maxBytes, () => fallback(full), undefined, budgetGuard, now);
};

export type ByteRange = { offset: number; length?: number } | { suffix: number };

interface ResolvedRange {
  offset: number;
  length: number;
}

// One `bytes=` range. Anything else (several ranges, other units, a
// malformed value, or an unsafe integer) is ignored, which HTTP allows: the
// whole file is sent.
export const parseRange = (header: string | null): ByteRange | null => {
  const match = /^bytes=(\d*)-(\d*)$/i.exec(header?.trim() ?? "");
  if (!match) {
    return null;
  }
  const [, start = "", end = ""] = match;
  if (!start) {
    if (!end) {
      return null;
    }
    const suffix = Number(end);
    return end && Number.isSafeInteger(suffix) && suffix > 0 ? { suffix } : null;
  }
  const offset = Number(start);
  if (!Number.isSafeInteger(offset)) {
    return null;
  }
  if (!end) {
    return { offset };
  }
  const last = Number(end);
  if (!Number.isSafeInteger(last) || last < offset) {
    return null;
  }
  const length = last - offset + 1;
  return Number.isSafeInteger(length) ? { offset, length } : null;
};

// A range clamped to the file, or "unsatisfiable" when it starts past the end.
export const resolveRange = (range: ByteRange, size: number): ResolvedRange | "unsatisfiable" => {
  if (!Number.isSafeInteger(size) || size <= 0) {
    return "unsatisfiable";
  }
  if ("suffix" in range) {
    if (!Number.isSafeInteger(range.suffix) || range.suffix <= 0) {
      return "unsatisfiable";
    }
    const length = Math.min(range.suffix, size);
    return length > 0 ? { offset: size - length, length } : "unsatisfiable";
  }
  if (!Number.isSafeInteger(range.offset) || range.offset < 0 || range.offset >= size) {
    return "unsatisfiable";
  }
  if (range.length !== undefined && (!Number.isSafeInteger(range.length) || range.length <= 0)) {
    return "unsatisfiable";
  }
  const rest = size - range.offset;
  return { offset: range.offset, length: Math.min(range.length ?? rest, rest) };
};

export const contentRange = ({ offset, length }: ResolvedRange, size: number) =>
  `bytes ${offset}-${offset + length - 1}/${size}`;

export const baseHeaders = (type: string, state: CacheState) => ({
  "Content-Type": type,
  "Content-Disposition": "inline",
  "X-Content-Type-Options": "nosniff",
  "Cache-Control": MEDIA_CACHE_CONTROL,
  "Accept-Ranges": "bytes",
  [CACHE_HEADER]: state,
});

export const unsatisfiableResponse = (size: number) =>
  new Response(null, {
    status: 416,
    headers: { "Content-Range": `bytes */${size}`, "Cache-Control": "no-store" },
  });

// A stored object as a reply, partial when it was read with a range.
export const objectResponse = (object: R2ObjectBody, range: ByteRange | null, state: CacheState) => {
  const type = object.httpMetadata?.contentType ?? "application/octet-stream";
  const headers = new Headers(baseHeaders(type, state));
  const size = object.size ?? 0;
  if (object.httpEtag) {
    headers.set("ETag", object.httpEtag);
  }
  const resolved = range ? resolveRange(range, size) : null;
  if (resolved === "unsatisfiable") {
    object.body?.cancel().catch(() => undefined);
    return unsatisfiableResponse(size);
  }
  if (resolved) {
    headers.set("Content-Range", contentRange(resolved, size));
    headers.set("Content-Length", String(resolved.length));
    return new Response(object.body, { status: 206, headers });
  }
  headers.set("Content-Length", String(size));
  return new Response(object.body, { headers });
};

export const bufferResponse = (bytes: ArrayBuffer, type: string, state: CacheState) =>
  new Response(bytes, { headers: { ...baseHeaders(type, state), "Content-Length": String(bytes.byteLength) } });

// Workers' fetch decodes a compressed body, so its Content-Length (of the
// encoded bytes) no longer matches what is read.
export const isEncoded = (headers: Headers) => {
  const encoding = headers.get("content-encoding")?.trim().toLowerCase();
  return Boolean(encoding && encoding !== "identity");
};

// The upstream size, when it is known and matches the bytes read.
export const declaredLength = (headers: Headers) => {
  if (isEncoded(headers)) {
    return null;
  }
  const raw = headers.get("content-length")?.trim() ?? "";
  if (!/^\d+$/.test(raw)) {
    return null;
  }
  const declared = Number(raw);
  return Number.isSafeInteger(declared) && declared >= 0 ? declared : null;
};

export type FixedLengthStreamFactory = (length: number) => TransformStream<Uint8Array, Uint8Array>;

const defaultFixedLengthStream: FixedLengthStreamFactory = (length) => new FixedLengthStream(length);

// Stores an upstream body without holding it in memory when its length is
// known; otherwise `fallback` reads it (capped) first. Empty bodies are
// never stored, since a bad reply would then stick for 30 days.
export const storeUpstream = async (
  store: Pick<R2Bucket, "list" | "put">,
  key: string,
  upstream: Response,
  type: string,
  maxBytes: number,
  fallback: () => Promise<ArrayBuffer | null>,
  createFixedLengthStream: FixedLengthStreamFactory = defaultFixedLengthStream,
  budgetGuard?: MediaBudgetGuard,
  now?: number
) => {
  const declared = declaredLength(upstream.headers);
  const httpMetadata = { contentType: type };
  if (declared !== null && upstream.body) {
    if (declared === 0 || declared > maxBytes) {
      await upstream.body.cancel();
      return false;
    }
    if (budgetGuard && !(await budgetGuard.canStore(store, declared, now))) {
      await upstream.body.cancel();
      return false;
    }
    const fixed = createFixedLengthStream(declared);
    const [put] = await Promise.all([
      store.put(key, fixed.readable, { httpMetadata }),
      upstream.body.pipeTo(fixed.writable),
    ]);
    if (put === null) {
      return false;
    }
    budgetGuard?.recordWrite(put?.size ?? declared);
    return true;
  }
  const bytes = await fallback();
  if (!bytes || bytes.byteLength === 0 || bytes.byteLength > maxBytes) {
    return false;
  }
  if (budgetGuard && !(await budgetGuard.canStore(store, bytes.byteLength, now))) {
    return false;
  }
  const put = await store.put(key, bytes, { httpMetadata });
  if (put === null) {
  if (put === null) return false;
  budgetGuard?.recordWrite(put?.size ?? bytes.byteLength);
  return true;
};

export interface StoreVideoDeps {
  fetchUpstream: (target: URL) => Promise<Response | null>;
  typeOf: (upstream: Response, target: URL) => string | null;
  readBody?: (upstream: Response, maxBytes: number) => Promise<ArrayBuffer | null>;
  createFixedLengthStream?: FixedLengthStreamFactory;
}

export const storeVideo = async (
  store: R2Bucket,
  key: string,
  target: URL,
  maxBytes: number,
  { fetchUpstream, typeOf, readBody = readLimitedBody, createFixedLengthStream }: StoreVideoDeps
) => {
  const upstream = await fetchUpstream(target);
  const type = upstream ? typeOf(upstream, target) : null;
  if (!upstream?.ok || upstream.status !== 200 || !type) {
    await upstream?.body?.cancel().catch(() => undefined);
    return false;
  }
  return storeUpstream(
    store,
    key,
    upstream,
    type,
    maxBytes,
    () => readBody(upstream, maxBytes),
    createFixedLengthStream
  ).catch(() => false);
};

// Passes a body through, failing it once more than `maxBytes` have gone by.
export const limitedStream = (body: ReadableStream<Uint8Array>, maxBytes: number) => {
  let total = 0;
  return body.pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        total += chunk.byteLength;
        if (total > maxBytes) {
          controller.error(new Error("Upstream media too large"));
          return;
        }
        controller.enqueue(chunk);
      },
    })
  );
};

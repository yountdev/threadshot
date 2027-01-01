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
  store: R2Bucket,
  key: string,
  upstream: Response,
  type: string,
  maxBytes: number,
  fallback: () => Promise<ArrayBuffer | null>,
  createFixedLengthStream: FixedLengthStreamFactory = defaultFixedLengthStream
) => {
  const declared = declaredLength(upstream.headers);
  const httpMetadata = { contentType: type };
  if (declared !== null && upstream.body) {
    if (declared === 0 || declared > maxBytes) {
      await upstream.body.cancel();
      return false;
    }
    const fixed = createFixedLengthStream(declared);
    const [put] = await Promise.all([
      store.put(key, fixed.readable, { httpMetadata }),
      upstream.body.pipeTo(fixed.writable),
    ]);
    return put !== null;
  }
  const bytes = await fallback();
  if (!bytes || bytes.byteLength === 0 || bytes.byteLength > maxBytes) {
    return false;
  }
  const put = await store.put(key, bytes, { httpMetadata });
  return put !== null;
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

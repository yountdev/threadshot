// Pictures, GIFs and videos fetched through /api/img are kept in R2, so a
// repeat request anywhere is served from there instead of X or Reddit. The
// Cache API sits in front, per data center. Pure helpers stay at the top so
// node tests can import them.

import { sha256Hex } from "./authCore.ts";

export const CACHE_HEADER = "X-Threadshot-Cache";
export type CacheState = "edge" | "r2" | "miss";

// The bucket's lifecycle rule deletes media/ after 30 days.
export const mediaKey = async (url: string) => `media/${await sha256Hex(url)}`;

export const MEDIA_CACHE_CONTROL = "public, max-age=86400, s-maxage=86400";

interface ResolvedRange {
  offset: number;
  length: number;
}

// R2 reports a range as asked: an offset and length, or a suffix.
export const resolveRange = (
  range: { offset?: number; length?: number; suffix?: number } | undefined,
  size: number
): ResolvedRange | null => {
  if (!range) {
    return null;
  }
  if (range.suffix !== undefined) {
    const length = Math.min(range.suffix, size);
    return { offset: size - length, length };
  }
  const offset = range.offset ?? 0;
  return { offset, length: range.length ?? Math.max(0, size - offset) };
};

export const contentRange = ({ offset, length }: ResolvedRange, size: number) =>
  `bytes ${offset}-${offset + length - 1}/${size}`;

const baseHeaders = (type: string, state: CacheState) => ({
  "Content-Type": type,
  "Content-Disposition": "inline",
  "X-Content-Type-Options": "nosniff",
  "Cache-Control": MEDIA_CACHE_CONTROL,
  "Accept-Ranges": "bytes",
  [CACHE_HEADER]: state,
});

// A stored object as a reply, partial when the request asked for a range.
export const objectResponse = (object: R2ObjectBody, wantsRange: boolean, state: CacheState) => {
  const type = object.httpMetadata?.contentType ?? "application/octet-stream";
  const headers = new Headers(baseHeaders(type, state));
  const size = object.size ?? 0;
  if (object.httpEtag) {
    headers.set("ETag", object.httpEtag);
  }
  const range = wantsRange ? resolveRange(object.range, size) : null;
  if (range && (range.offset > 0 || range.length < size)) {
    headers.set("Content-Range", contentRange(range, size));
    headers.set("Content-Length", String(range.length));
    return new Response(object.body, { status: 206, headers });
  }
  headers.set("Content-Length", String(size));
  return new Response(object.body, { headers });
};

export const bufferResponse = (bytes: ArrayBuffer, type: string, state: CacheState) =>
  new Response(bytes, { headers: baseHeaders(type, state) });

// Stores an upstream body without holding it in memory when its length is
// known; otherwise `fallback` reads it (capped) first.
export const storeUpstream = async (
  store: R2Bucket,
  key: string,
  upstream: Response,
  type: string,
  maxBytes: number,
  fallback: () => Promise<ArrayBuffer | null>
) => {
  const declared = Number(upstream.headers.get("content-length") ?? NaN);
  const httpMetadata = { contentType: type };
  if (Number.isFinite(declared) && declared > 0 && upstream.body) {
    if (declared > maxBytes) {
      await upstream.body.cancel();
      return false;
    }
    const fixed = new FixedLengthStream(declared);
    const [put] = await Promise.all([
      store.put(key, fixed.readable, { httpMetadata }),
      upstream.body.pipeTo(fixed.writable),
    ]);
    return put !== null;
  }
  const bytes = await fallback();
  if (!bytes) {
    return false;
  }
  await store.put(key, bytes, { httpMetadata });
  return true;
};

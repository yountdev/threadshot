// Shared rules for the same-origin image proxy: which hosts and Content-Types
// are safe to forward, and how large a response may be.

export const ALLOWED_IMAGE_HOST =
  /(^|\.)(redd\.it|redditmedia\.com|redditstatic\.com)$|^(pbs\.twimg\.com|cdn\.bsky\.app|video\.bsky\.app|video\.cdn\.bsky\.app)$/;
export const REDDIT_VIDEO_PROXY_HOST = /^(i|preview|external-preview)\.redd\.it$/;
// Reddit's DASH host serves manifests and separate audio/video streams.
export const REDDIT_DASH_HOST = /^v\.redd\.it$/;

// X's video host, for videos and GIFs (which X serves as MP4). Only MP4 is
// accepted from it.
export const ALLOWED_VIDEO_HOST = /^video\.twimg\.com$/;

const ALLOWED_REDDIT_DASH_TYPES = new Set([
  "application/dash+xml",
  "audio/mp4",
  "video/mp4",
]);

// SVG (and anything else) is rejected so a navigated proxy URL cannot run
// script on this origin. Parameters after `;` are ignored.
const ALLOWED_IMAGE_TYPES = new Set([
  "image/jpeg",
  "image/png",
  "image/gif",
  "image/webp",
  "image/avif",
]);

// Cap keeps the deployment from becoming an open CDN relay for huge assets.
export const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
// X's videos (src/server/x.ts picks a variant under this). They are streamed,
// never held in memory. Reddit's MP4 copies of GIFs keep the picture cap.
export const MAX_VIDEO_BYTES = 128 * 1024 * 1024;

export const maxBytesFor = (type: string, host: string) =>
  type === "video/mp4" && ALLOWED_VIDEO_HOST.test(host) ? MAX_VIDEO_BYTES : MAX_IMAGE_BYTES;

// X ignores query values it doesn't know, so each made-up one would be a new
// download and a new stored copy. Only the ones X uses are kept.
const KEPT_PARAMS: Record<string, Record<string, RegExp>> = {
  "video.twimg.com": { tag: /^\d{1,3}$/ },
  "pbs.twimg.com": { format: /^[a-z]{3,4}$/, name: /^[a-z0-9]{1,12}$/ },
};

const canonicalTarget = (target: URL): URL => {
  const kept = KEPT_PARAMS[target.hostname];
  if (!kept) {
    return target;
  }
  const canonical = new URL(target.origin + target.pathname);
  for (const [name, pattern] of Object.entries(kept)) {
    const value = target.searchParams.get(name);
    if (value !== null && pattern.test(value)) {
      canonical.searchParams.set(name, value);
    }
  }
  return canonical;
};

// Any https address on the default port, without user info.
export const httpsTarget = (raw: string): URL | null => {
  let target: URL;
  try {
    target = new URL(raw);
  } catch {
    return null;
  }
  return target.protocol === "https:" && !target.port && !target.username && !target.password
    ? target
    : null;
};

export const parseImageTarget = (raw: string): URL | null => {
  const target = httpsTarget(raw);
  return target && ALLOWED_IMAGE_HOST.test(target.hostname) ? target : null;
};

// Images and Reddit's MP4s/DASH streams, or MP4 files from X's video host.
export const parseMediaTarget = (raw: string): URL | null => {
  const target = httpsTarget(raw);
  if (!target) {
    return null;
  }
  if (ALLOWED_VIDEO_HOST.test(target.hostname)) {
    return target.pathname.endsWith(".mp4") ? canonicalTarget(target) : null;
  }
  if (REDDIT_DASH_HOST.test(target.hostname)) {
    return target.pathname.length > 1 ? canonicalTarget(target) : null;
  }
  return ALLOWED_IMAGE_HOST.test(target.hostname) ? canonicalTarget(target) : null;
};

export const allowedImageType = (
  contentType: string,
  { allowVideo = false, host }: { allowVideo?: boolean; host?: string } = {}
): string | null => {
  const media = contentType.split(";", 1)[0]?.trim().toLowerCase() ?? "";
  if (host && ALLOWED_VIDEO_HOST.test(host)) {
    return media === "video/mp4" ? media : null;
  }
  if (host && REDDIT_DASH_HOST.test(host)) {
    return ALLOWED_REDDIT_DASH_TYPES.has(media) ? media : null;
  }
  if (ALLOWED_IMAGE_TYPES.has(media)) {
    return media;
  }
  // Reddit's MP4 copies of GIFs sit on i/preview/external-preview.redd.it.
  return allowVideo && media === "video/mp4" ? media : null;
};

// Read at most `maxBytes` from a request or response body. Returns null when the stream
// is missing or larger than the cap (including a declared Content-Length).
export const readLimitedBody = async (
  upstream: Request | Response,
  maxBytes = MAX_IMAGE_BYTES
): Promise<ArrayBuffer | null> => {
  const declared = upstream.headers.get("content-length");
  if (declared) {
    const length = Number(declared);
    if (Number.isFinite(length) && length > maxBytes) {
      return null;
    }
  }

  const body = upstream.body;
  if (!body) {
    return new ArrayBuffer(0);
  }

  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) {
      break;
    }
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }

  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out.buffer.slice(out.byteOffset, out.byteOffset + out.byteLength);
};

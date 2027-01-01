// Shared rules for the same-origin image proxy: which hosts and Content-Types
// are safe to forward, and how large a response may be.

import { isPublicHost } from "../lib/mastodon.ts";
import { constantTimeEqual, hmacSha256Hex } from "./authCore.ts";

export const ALLOWED_IMAGE_HOST =
  /(^|\.)(redd\.it|redditmedia\.com|redditstatic\.com)$|^(pbs\.twimg\.com|abs\.twimg\.com|media\.tenor\.com|cdn\.bsky\.app|video\.bsky\.app|video\.cdn\.bsky\.app)$/;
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
// X's and Mastodon's videos. They are streamed, never held in memory when
// Content-Length is known. Reddit's MP4 copies of GIFs keep the picture cap.
export const MAX_VIDEO_BYTES = 128 * 1024 * 1024;

export const maxBytesFor = (type: string, host: string, isSignedVideo = false) =>
  type === "video/mp4" && (ALLOWED_VIDEO_HOST.test(host) || isSignedVideo)
    ? MAX_VIDEO_BYTES
    : MAX_IMAGE_BYTES;

// X ignores query values it doesn't know, so each made-up one would be a new
// download and a new stored copy. Only the ones X uses are kept.
const KEPT_PARAMS: Record<string, Record<string, RegExp>> = {
  "video.twimg.com": { tag: /^\d{1,3}$/ },
  "pbs.twimg.com": { format: /^[a-z]{3,4}$/, name: /^[a-z0-9_]{1,16}$/ },
};

export type MediaKind = "image" | "video";

export const MEDIA_TOKEN_TTL_SECONDS = 3600;
const HEX_SHA256 = /^[0-9a-f]{64}$/;
const INTEGER_DIGITS = /^\d+$/;

const mediaTokenPayload = (kind: MediaKind, exp: number, targetHref: string) =>
  `${kind}\n${exp}\n${targetHref}`;

// Produces a stateless HMAC-signed /api/img path for an approved Mastodon media URL.
export const signMediaUrl = async (
  target: URL,
  kind: MediaKind,
  key: string,
  {
    nowSeconds = Math.floor(Date.now() / 1000),
    ttlSeconds = MEDIA_TOKEN_TTL_SECONDS,
  }: { nowSeconds?: number; ttlSeconds?: number } = {}
): Promise<string> => {
  const exp = nowSeconds + ttlSeconds;
  const sig = await hmacSha256Hex(key, mediaTokenPayload(kind, exp, target.href));
  const params = new URLSearchParams([
    ["u", target.href],
    ["k", kind],
    ["exp", String(exp)],
    ["sig", sig],
  ]);
  return `/api/img?${params.toString()}`;
};

export interface VerifiedSignedMedia {
  target: URL;
  kind: MediaKind;
}

// Verifies an HMAC-signed /api/img request. Fails closed when the signing key
// is absent, the token is expired or tampered, or the target is not a public HTTPS host.
export const verifySignedMediaParams = async (
  params: URLSearchParams,
  {
    key,
    ownHost,
    nowSeconds = Math.floor(Date.now() / 1000),
  }: { key?: string | null; ownHost?: string; nowSeconds?: number }
): Promise<VerifiedSignedMedia | null> => {
  if (!key) {
    return null;
  }
  const raw = params.get("u") ?? "";
  const kind = params.get("k");
  const expRaw = params.get("exp") ?? "";
  const sig = params.get("sig") ?? "";
  if (
    (kind !== "image" && kind !== "video") ||
    !INTEGER_DIGITS.test(expRaw) ||
    !HEX_SHA256.test(sig)
  ) {
    return null;
  }
  const exp = Number(expRaw);
  if (!Number.isSafeInteger(exp) || exp <= nowSeconds) {
    return null;
  }
  const target = httpsTarget(raw);
  if (!target || !isPublicHost(target.hostname, ownHost)) {
    return null;
  }
  const expected = await hmacSha256Hex(key, mediaTokenPayload(kind, exp, target.href));
  if (!constantTimeEqual(sig, expected)) {
    return null;
  }
  return { target, kind };
};

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
export const MAX_UPSTREAM_REDIRECTS = 3;

// Follows up to MAX_UPSTREAM_REDIRECTS hops, re-validating HTTPS and
// isPublicHost on every hop so an upstream cannot bounce the proxy onto a
// private network, HTTP origin, or self-referential host.
export const fetchUpstreamWithRedirects = async (
  target: URL,
  {
    headers,
    timeoutMs,
    ownHost,
    fetchImpl = fetch,
    maxRedirects = MAX_UPSTREAM_REDIRECTS,
  }: {
    headers: HeadersInit;
    timeoutMs: number;
    ownHost?: string;
    fetchImpl?: typeof fetch;
    maxRedirects?: number;
  }
): Promise<Response | null> => {
  const signal = AbortSignal.timeout(timeoutMs);
  let current = target;
  for (let hop = 0; hop <= maxRedirects; hop += 1) {
    const res = await fetchImpl(current, {
      redirect: "manual",
      headers,
      signal,
    }).catch(() => null);
    if (!res) {
      return null;
    }
    if (!REDIRECT_STATUSES.has(res.status)) {
      return res;
    }
    await res.body?.cancel().catch(() => undefined);
    if (hop === maxRedirects) {
      return null;
    }
    const location = res.headers.get("location");
    if (!location) {
      return null;
    }
    let resolved: URL;
    try {
      resolved = new URL(location, current);
    } catch {
      return null;
    }
    const next = httpsTarget(resolved.href);
    if (!next || !isPublicHost(next.hostname, ownHost)) {
      return null;
    }
    current = next;
  }
  return null;
};

// Signed Reddit preview hosts require original query parameter order for HMAC
// validation. Only known Reddit preview parameters are kept, and only when a
// valid signature (`s`) is present.
const SIGNED_REDDIT_HOST = /^(preview|external-preview)\.redd\.it$|(^|\.)redditmedia\.com$/;
const REDDIT_PREVIEW_PARAMS = new Set([
  "width",
  "height",
  "crop",
  "auto",
  "format",
  "v",
  "frame",
  "blur",
  "s",
]);
const REDDIT_SIGNATURE = /^[a-zA-Z0-9_-]{1,128}$/;

const canonicalTarget = (target: URL): URL => {
  const canonical = new URL(target.origin + target.pathname);
  const kept = KEPT_PARAMS[target.hostname];
  if (kept) {
    for (const [name, pattern] of Object.entries(kept)) {
      const value = target.searchParams.get(name);
      if (value !== null && pattern.test(value)) {
        canonical.searchParams.set(name, value);
      }
    }
    return canonical;
  }

  if (SIGNED_REDDIT_HOST.test(target.hostname)) {
    const signature = target.searchParams.get("s");
    if (signature && REDDIT_SIGNATURE.test(signature)) {
      const seen = new Set<string>();
      for (const [name, value] of target.searchParams.entries()) {
        if (REDDIT_PREVIEW_PARAMS.has(name) && !seen.has(name)) {
          seen.add(name);
          canonical.searchParams.append(name, value);
        }
      }
    }
    return canonical;
  }

  // Static-path hosts (i.redd.it, cdn.bsky.app, video.bsky.app,
  // video.cdn.bsky.app, redditstatic.com, etc.) ignore query strings.
  return canonical;
};

// Any https address on the default port, without user info. Fragments are
// stripped so no host creates fragment-based cache keys.
export const httpsTarget = (raw: string): URL | null => {
  let target: URL;
  try {
    target = new URL(raw);
  } catch {
    return null;
  }
  if (target.protocol !== "https:" || target.port || target.username || target.password) {
    return null;
  }
  target.hash = "";
  return target;
};

export const parseImageTarget = (raw: string): URL | null => {
  const target = httpsTarget(raw);
  return target && ALLOWED_IMAGE_HOST.test(target.hostname) ? canonicalTarget(target) : null;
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
  const declared = upstream.headers.get("content-length")?.trim() ?? "";
  if (/^\d+$/.test(declared)) {
    const length = Number(declared);
    if (Number.isFinite(length) && length > maxBytes) {
      await upstream.body?.cancel().catch(() => {});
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

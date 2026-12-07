import type { APIContext, APIRoute } from "astro";

import { edgeCached, limitVisitor } from "../../server/edge";
import {
  allowedImageType,
  httpsTarget,
  MAX_IMAGE_BYTES,
  parseImageTarget,
  readLimitedBody,
  REDDIT_VIDEO_PROXY_HOST,
} from "../../server/img";
import { isMastodonMediaUrl } from "../../server/mastodon";
import { USER_AGENT } from "../../server/reddit";

const TIMEOUT_MS = 10_000;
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
  let target = parseImageTarget(raw);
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

  const cacheKey = `${url.origin}${url.pathname}?u=${encodeURIComponent(target.href)}`;
  return edgeCached(context, () => load(context, target), cacheKey);
};

const load = async (context: APIContext, target: URL) => {
  const retryAfter = await limitVisitor("IMG_LIMIT", context);
  if (retryAfter) {
    return new Response("Too many images loaded at once. Wait a minute and try again.", {
      status: 429,
      headers: { ...NOT_CACHED, "Retry-After": String(retryAfter) },
    });
  }

  // Workers have no "error" redirect mode; a redirect is not ok, so it fails.
  const upstream = await fetch(target, {
    redirect: "manual",
    headers: { "User-Agent": USER_AGENT },
    signal: AbortSignal.timeout(TIMEOUT_MS),
  }).catch(() => null);
  const allowVideo = REDDIT_VIDEO_PROXY_HOST.test(target.hostname);
  const type = upstream
    ? allowedImageType(upstream.headers.get("content-type") ?? "", { allowVideo })
    : null;
  if (!upstream?.ok || !type) {
    return new Response("Upstream image unavailable", { status: 502, headers: NOT_CACHED });
  }

  const bytes = await readLimitedBody(upstream, MAX_IMAGE_BYTES).catch(() => null);
  if (!bytes) {
    return new Response("Upstream image too large", { status: 502, headers: NOT_CACHED });
  }

  return new Response(bytes, {
    headers: {
      "Content-Type": type,
      "Content-Disposition": "inline",
      "X-Content-Type-Options": "nosniff",
      "Cache-Control": "public, max-age=86400, s-maxage=86400",
    },
  });
};

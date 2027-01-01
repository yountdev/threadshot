// Images from Reddit's and X's CDNs are routed through our own proxy so that
// modern-screenshot can read them when generating the screenshot. The sample
// posts' pictures are served from this site already, and frames picked from a
// video are JPEG data URLs. A thread can be crafted, so any other scheme is
// dropped: a protocol-relative URL or a data: document would load in the
// browser and never pass the proxy's host allowlist.
const isLocalAsset = (src: string) =>
  src.startsWith("/sample/") && !src.includes("..") && !src.includes("\\");

// videoFrame.capture writes these. SVG and HTML data URLs are not frames.
const isCapturedFrame = (src: string) => src.startsWith("data:image/jpeg;base64,");

// Signed /api/img URLs produced by /api/mastodon for Mastodon media.
export const isSignedProxyUrl = (src: string, expectedKind?: "image" | "video"): boolean => {
  if (!src.startsWith("/api/img?")) {
    return false;
  }
  try {
    const params = new URL(src, "https://threadshot.invalid").searchParams;
    const targetUrl = params.get("u");
    const kind = params.get("k");
    const exp = params.get("exp");
    const sig = params.get("sig");
    const kindOk = expectedKind ? kind === expectedKind : kind === "image" || kind === "video";
    return Boolean(
      targetUrl?.startsWith("https://") &&
        kindOk &&
        exp &&
        /^\d+$/.test(exp) &&
        sig &&
        /^[0-9a-f]{64}$/.test(sig)
    );
  } catch {
    return false;
  }
};

export const proxiedImageSrc = (src: string | undefined): string | undefined => {
  if (!src || isLocalAsset(src) || isCapturedFrame(src) || isSignedProxyUrl(src)) {
    return src || undefined;
  }
  if (src.startsWith("https://")) {
    return `/api/img?u=${encodeURIComponent(src)}`;
  }
  return undefined;
};

// X serves its pictures at a named size unless the URL already picks one.
// Bluesky's and Mastodon's pictures, drawn on the same card, come at one size.
export const xImageSrc = (url: string, size: "small" | "large" = "large") =>
  proxiedImageSrc(
    url.startsWith("https://pbs.twimg.com/") && !url.includes("?") ? `${url}?name=${size}` : url
  );

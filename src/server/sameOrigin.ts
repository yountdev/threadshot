// The page's fetch sets Origin. A missing Origin is a non-browser client,
// which must not drive Reddit token and listing calls through this worker.
export const isSameOrigin = (request: Request, url: URL) =>
  request.headers.get("origin") === url.origin;

// Strict same-origin check for GET routes (authenticated endpoints and the
// image proxy): rejects cross-site and sibling-subdomain (same-site) requests.
export const isSameOriginGet = (request: Request, url: URL): boolean => {
  const site = request.headers.get("sec-fetch-site");
  if (site === "cross-site" || site === "same-site") {
    return false;
  }
  if (site === "same-origin") {
    return true;
  }
  if (isSameOrigin(request, url)) {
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

// Authenticated routes only accept same-origin requests, never sibling subdomains.
// State-changing requests always require a matching Origin header.
export const isSameOriginRequest = (request: Request, url: URL): boolean =>
  request.method === "GET"
    ? isSameOriginGet(request, url)
    : request.headers.get("sec-fetch-site") !== "same-site" &&
      request.headers.get("sec-fetch-site") !== "cross-site" &&
      isSameOrigin(request, url);

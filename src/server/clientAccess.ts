// Same-origin browser fetch from the editor sends Sec-Fetch-Site: same-origin
// (and usually Origin). Cross-site browser use is blocked; tools that send
// neither header (curl, scrapers) are refused so the unauthenticated relays
// are not an open proxy. Reddit credential routes require a matching Origin
// and their own rate limit — do not reuse this check there.
export const isAllowedClient = (request: Request, url: URL): boolean => {
  const site = request.headers.get("sec-fetch-site");
  if (site === "cross-site") {
    return false;
  }
  if (site === "same-origin" || site === "same-site") {
    return true;
  }
  const origin = request.headers.get("origin");
  return origin === url.origin;
};

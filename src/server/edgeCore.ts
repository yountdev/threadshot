import { json, NOT_CACHED } from "./http.ts";
import { UpstreamError } from "./upstream.ts";

export const GENERIC_UPSTREAM_ERROR = "Could not load that post. Try again in a moment.";

export interface EdgeCacheLike {
  match: (request: Request) => Promise<Response | undefined>;
  put: (request: Request, response: Response) => Promise<void>;
}

// Wraps Cloudflare's Cache API so transient cache.match or cache.put failures
// never fail user requests.
export const withEdgeCache = async (
  cache: EdgeCacheLike | undefined,
  waitUntil: (promise: Promise<unknown>) => void,
  load: () => Promise<Response>,
  cacheUrl: string
): Promise<Response> => {
  const key = new Request(cacheUrl);
  if (cache) {
    let hit: Response | undefined;
    try {
      hit = await cache.match(key);
    } catch {
      hit = undefined;
    }
    if (hit) {
      return new Response(hit.body, hit);
    }
  }
  const response = await load();
  if (cache && /\bs-maxage=\d+/.test(response.headers.get("Cache-Control") ?? "")) {
    try {
      waitUntil(Promise.resolve(cache.put(key, response.clone())).catch(() => {}));
    } catch {
      // Ignore cache write errors so the loaded response still returns.
    }
  }
  return response;
};

// Maps a thrown error from a sourceRoute loader to a safe JSON response,
// never exposing raw runtime Error.message when noAnswer is omitted.
export const sourceErrorResponse = (
  error: unknown,
  noAnswer?: string,
  errorCache?: Record<number, HeadersInit>
): Response => {
  const isUpstream = error instanceof UpstreamError;
  const status = isUpstream ? error.status : 502;
  const message = isUpstream ? error.message : (noAnswer ?? GENERIC_UPSTREAM_ERROR);
  return json({ error: message }, status, errorCache?.[status] ?? NOT_CACHED);
};

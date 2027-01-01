import { json, NOT_CACHED } from "./http.ts";
import { UpstreamError } from "./upstream.ts";

export const GENERIC_UPSTREAM_ERROR = "Could not load that post. Try again in a moment.";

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

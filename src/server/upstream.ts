import { readLimitedBody } from "./img.ts";

// The release in package.json, not the per-commit site version.
export const APP_VERSION = "3.0.0";

// Workers send no User-Agent of their own, and several APIs refuse requests
// without one. FxTwitter asks for one that names the app.
export const JSON_HEADERS = {
  Accept: "application/json",
  "User-Agent": `threadshot/${APP_VERSION} (+https://threadshot.app)`,
};

export const DEFAULT_MAX_UPSTREAM_JSON_BYTES = 2 * 1024 * 1024;
const DEFAULT_UPSTREAM_JSON_ERROR = "Upstream returned an unreadable response.";

// A site the post comes from refused or failed, with the status to answer
// with and a message the visitor can act on. No parameter property: the
// tests run this file through Node's type stripping, which rejects them.
export class UpstreamError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

const isJsonContentType = (header: string | null): boolean => {
  const media = (header ?? "").split(";", 1)[0]?.trim().toLowerCase() ?? "";
  return (
    media === "application/json" ||
    /^[a-z0-9!#$&^_.+-]+\/[a-z0-9!#$&^_.+-]+\+json$/.test(media)
  );
};

export interface ReadUpstreamJsonOptions {
  maxBytes?: number;
  message?: string;
}

// Validate that an upstream response carries JSON, read at most `maxBytes`,
// and parse it as UTF-8 JSON. Cancels unused streams and throws UpstreamError(502)
// on non-JSON content types, oversized bodies, or malformed JSON.
export const readUpstreamJson = async <T = unknown>(
  res: Response,
  options: ReadUpstreamJsonOptions = {}
): Promise<T> => {
  const maxBytes = options.maxBytes ?? DEFAULT_MAX_UPSTREAM_JSON_BYTES;
  const message = options.message ?? DEFAULT_UPSTREAM_JSON_ERROR;

  if (!isJsonContentType(res.headers.get("content-type"))) {
    await res.body?.cancel().catch(() => {});
    throw new UpstreamError(502, message);
  }

  const bytes = await readLimitedBody(res, maxBytes).catch(() => null);
  if (bytes === null) {
    throw new UpstreamError(502, message);
  }

  try {
    return JSON.parse(new TextDecoder().decode(bytes)) as T;
  } catch {
    throw new UpstreamError(502, message);
  }
};

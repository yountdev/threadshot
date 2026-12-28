import { readLimitedBody } from "./img.ts";

export const NOT_CACHED = { "Cache-Control": "no-store" };

const DEFAULT_MAX_JSON_BYTES = 64 * 1024;

export const json = (body: unknown, status = 200, headers: HeadersInit = NOT_CACHED) =>
  Response.json(body, { status, headers });

export const fail = (status: number, error: string) => json({ error }, status);

export const readJson = async (
  request: Request,
  maxBytes = DEFAULT_MAX_JSON_BYTES
): Promise<Record<string, unknown> | Response> => {
  let buffer: ArrayBuffer | null;
  try {
    buffer = await readLimitedBody(request, maxBytes);
  } catch {
    return fail(400, "Invalid JSON body.");
  }
  if (buffer === null) {
    return fail(413, "Request body is too large.");
  }
  const text = new TextDecoder().decode(buffer).trim();
  if (!text) {
    return {};
  }
  try {
    const body = JSON.parse(text);
    return body && typeof body === "object" && !Array.isArray(body)
      ? (body as Record<string, unknown>)
      : fail(400, "Invalid JSON body.");
  } catch {
    return fail(400, "Invalid JSON body.");
  }
};

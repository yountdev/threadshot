import { readLimitedBody } from "./img.ts";

export const NOT_CACHED = { "Cache-Control": "no-store" };

const DEFAULT_MAX_JSON_BYTES = 64 * 1024;

export const json = (body: unknown, status = 200, headers: HeadersInit = NOT_CACHED) =>
  Response.json(body, { status, headers });

export const fail = (status: number, error: string) => json({ error }, status);

export const readJson = async (
  request: Request,
  maxBytes = DEFAULT_MAX_JSON_BYTES
): Promise<Record<string, unknown>> => {
  try {
    const buffer = await readLimitedBody(request, maxBytes);
    if (!buffer) {
      return {};
    }
    const body = JSON.parse(new TextDecoder().decode(buffer));
    return body && typeof body === "object" && !Array.isArray(body)
      ? (body as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
};

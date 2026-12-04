export const NOT_CACHED = { "Cache-Control": "no-store" };

export const json = (body: unknown, status = 200, headers: HeadersInit = NOT_CACHED) =>
  Response.json(body, { status, headers });

export const fail = (status: number, error: string) => json({ error }, status);

export const readJson = async (request: Request): Promise<Record<string, unknown>> => {
  try {
    const body = await request.json();
    return body && typeof body === "object" ? (body as Record<string, unknown>) : {};
  } catch {
    return {};
  }
};

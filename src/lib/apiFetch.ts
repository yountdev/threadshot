// One of this site's /api routes, its answer checked before the page uses it.
export const fetchChecked = async <T>(
  url: string,
  isValid: (value: unknown) => value is T,
  unreadable: string,
  signal?: AbortSignal
): Promise<T> => {
  const res = await fetch(url, { signal });
  const body: unknown = await res.json().catch(() => null);
  if (!res.ok) {
    const message = (body as { error?: unknown } | null)?.error;
    throw new Error(typeof message === "string" ? message : `Request failed (${res.status})`);
  }
  if (!isValid(body)) {
    throw new Error(unreadable);
  }
  return body;
};

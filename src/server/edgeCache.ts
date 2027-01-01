// Pure Cache-Control validation and defensively guarded Cache API helper for
// Cloudflare edge caching, kept free of cloudflare:workers imports so tests
// can load it directly under node --test.

const DISALLOWED_DIRECTIVES = new Set(["no-store", "no-cache", "private"]);

// Returns true only when Cache-Control specifies a positive finite integer
// s-maxage and does not include private, no-store, or no-cache.
export const isEdgeCacheable = (cacheControl: string | null | undefined): boolean => {
  if (!cacheControl) {
    return false;
  }
  let sMaxAge: number | null = null;
  for (const rawDirective of cacheControl.split(",")) {
    const trimmed = rawDirective.trim();
    if (!trimmed) {
      continue;
    }
    const eqIndex = trimmed.indexOf("=");
    const name = (eqIndex === -1 ? trimmed : trimmed.slice(0, eqIndex)).trim().toLowerCase();
    if (DISALLOWED_DIRECTIVES.has(name)) {
      return false;
    }
    if (name === "s-maxage") {
      if (eqIndex === -1) {
        return false;
      }
      const rawValue = trimmed.slice(eqIndex + 1).trim();
      const value =
        rawValue.length >= 2 && rawValue.startsWith('"') && rawValue.endsWith('"')
          ? rawValue.slice(1, -1).trim()
          : rawValue;
      if (!/^\d+$/.test(value)) {
        return false;
      }
      const seconds = Number(value);
      if (!Number.isSafeInteger(seconds) || seconds <= 0) {
        return false;
      }
      sMaxAge = seconds;
    }
  }
  return sMaxAge !== null && sMaxAge > 0;
};

export interface EdgeCacheContext {
  url: { toString(): string };
  locals?: {
    cfContext?: {
      waitUntil?: (promise: Promise<unknown>) => void;
    };
  };
}

// Keeps a response with a positive s-maxage at this Cloudflare data center for
// that long, so repeat requests never reach X or Reddit. The Cache API does
// nothing on *.workers.dev, only on a custom domain.
export const edgeCached = async (
  context: EdgeCacheContext,
  load: () => Promise<Response>,
  cacheUrl = context.url.toString()
): Promise<Response> => {
  const cache = typeof caches === "undefined" ? undefined : caches.default;
  const key = cache ? new Request(cacheUrl) : undefined;
  if (cache && key) {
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
  if (cache && key && isEdgeCacheable(response.headers.get("Cache-Control"))) {
    const putPromise = Promise.resolve()
      .then(() => cache.put(key, response.clone()))
      .catch(() => undefined);
    const cfContext = context.locals?.cfContext;
    if (typeof cfContext?.waitUntil === "function") {
      cfContext.waitUntil(putPromise);
    } else {
      void putPromise;
    }
  }
  return response;
};

import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { afterEach, beforeEach, test } from "node:test";
import type { APIContext } from "astro";

const cfEnv: Record<string, unknown> = {};
(globalThis as Record<string, unknown>).__cfTestEnv = cfEnv;
(globalThis as Record<string, unknown>).__BUILD_VERSION__ = "test-build";

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "cloudflare:workers") {
      return {
        url: "data:text/javascript,export const env = globalThis.__cfTestEnv;",
        shortCircuit: true,
      };
    }
    return nextResolve(specifier, context);
  },
});

import { UpstreamError } from "../src/server/upstream.ts";

const {
  NOT_FOUND_CACHE,
  POST_CACHED,
  sourceRoute,
} = await import("../src/server/sourceRoute.ts");

const realCaches = (globalThis as Record<string, unknown>).caches;

const createMemoryCache = () => {
  const store = new Map<string, { body: string; status: number; headers: [string, string][] }>();
  const cache = {
    match: async (request: Request) => {
      const hit = store.get(request.url);
      return hit ? new Response(hit.body, { status: hit.status, headers: hit.headers }) : undefined;
    },
    put: async (request: Request, response: Response) => {
      store.set(request.url, {
        body: await response.text(),
        status: response.status,
        headers: [...response.headers.entries()],
      });
    },
  };
  return { store, cache };
};

const makeContext = (
  path: string,
  options: { secFetchSite?: string; waitUntil?: Promise<unknown>[] } = {}
): APIContext => {
  const url = new URL(path, "https://threadshot.app");
  const headers = new Headers();
  if (options.secFetchSite !== undefined) {
    headers.set("Sec-Fetch-Site", options.secFetchSite);
  } else {
    headers.set("Sec-Fetch-Site", "same-origin");
  }
  const waitUntil = options.waitUntil ?? [];
  return {
    request: new Request(url, { headers }),
    url,
    clientAddress: "198.51.100.5",
    locals: {
      cfContext: {
        waitUntil: (promise: Promise<unknown>) => {
          waitUntil.push(promise);
        },
      },
    },
  } as unknown as APIContext;
};

let memoryCache: ReturnType<typeof createMemoryCache>;

beforeEach(() => {
  for (const key of Object.keys(cfEnv)) {
    delete cfEnv[key];
  }
  memoryCache = createMemoryCache();
  (globalThis as Record<string, unknown>).caches = { default: memoryCache.cache };
});

afterEach(() => {
  if (realCaches === undefined) {
    delete (globalThis as Record<string, unknown>).caches;
  } else {
    (globalThis as Record<string, unknown>).caches = realCaches;
  }
});

test("sourceRoute rejects disallowed clients with 403 and invalid params with 400", async () => {
  const route = sourceRoute({
    parse: (params) => params.get("id") || null,
    invalid: "Missing id.",
    limit: "X_POST_LIMIT",
    load: async (id) => ({ id }),
    cacheKey: (id, url) => `${url.origin}/cache/${id}`,
    cache: POST_CACHED,
  });

  const denied = await route(makeContext("/api/x?id=1", { secFetchSite: "cross-site" }));
  assert.equal(denied.status, 403);

  const invalid = await route(makeContext("/api/x"));
  assert.equal(invalid.status, 400);
  assert.deepEqual(await invalid.json(), { error: "Missing id." });
});

test("sourceRoute enforces rate limits with Retry-After and supports dynamic limit names", async () => {
  cfEnv.X_POST_LIMIT = { limit: async () => ({ success: false }) };
  let pickedLimit = "";
  const route = sourceRoute({
    parse: (params) => params.get("id") || null,
    invalid: "Invalid",
    limit: (id) => {
      pickedLimit = id;
      return "X_POST_LIMIT";
    },
    tooMany: "Slow down.",
    load: async (id) => ({ id }),
    cacheKey: (id, url) => `${url.origin}/cache/${id}`,
    cache: POST_CACHED,
  });

  const limited = await route(makeContext("/api/x?id=42"));
  assert.equal(pickedLimit, "42");
  assert.equal(limited.status, 429);
  assert.equal(limited.headers.get("Retry-After"), "60");
  assert.deepEqual(await limited.json(), { error: "Slow down." });
});

test("sourceRoute serves cache hits without invoking load or rate limits, and caches misses", async () => {
  let loads = 0;
  const waitUntil: Promise<unknown>[] = [];
  const writtenStats: unknown[] = [];
  cfEnv.ANALYTICS = "on";
  cfEnv.STATS_SAMPLE = "1";
  cfEnv.EVENTS = {
    writeDataPoint: (point: unknown) => writtenStats.push(point),
  };

  const route = sourceRoute({
    parse: (params) => params.get("id") || null,
    invalid: "Invalid",
    limit: "HN_API_LIMIT",
    load: async (id) => {
      loads += 1;
      return { id, loads };
    },
    cacheKey: (id, url) => `${url.origin}/cache/hn/${id}`,
    cache: POST_CACHED,
    stat: "hn",
  });

  const miss = await route(makeContext("/api/hn?id=99", { waitUntil }));
  assert.equal(miss.status, 200);
  assert.deepEqual(await miss.json(), { id: "99", loads: 1 });
  await Promise.all(waitUntil);
  assert.equal(memoryCache.store.size, 1);

  // Even if rate limiter would reject, cache hit bypasses it
  cfEnv.HN_API_LIMIT = { limit: async () => ({ success: false }) };
  const hit = await route(makeContext("/api/hn?id=99"));
  assert.equal(hit.status, 200);
  assert.deepEqual(await hit.json(), { id: "99", loads: 1 });
  assert.equal(loads, 1);
  assert.equal(writtenStats.length, 2);
});

test("sourceRoute forwards UpstreamError status with errorCache and falls back to 502", async () => {
  const waitUntil: Promise<unknown>[] = [];
  const route = sourceRoute({
    parse: (params) => params.get("mode") || null,
    invalid: "Invalid",
    limit: "BSKY_API_LIMIT",
    load: async (mode) => {
      if (mode === "404") {
        throw new UpstreamError(404, "Not found upstream");
      }
      if (mode === "403") {
        throw new UpstreamError(403, "Forbidden upstream");
      }
      throw new Error("boom");
    },
    cacheKey: (mode, url) => `${url.origin}/cache/err/${mode}`,
    cache: POST_CACHED,
    errorCache: { 404: NOT_FOUND_CACHE },
    noAnswer: "Upstream did not answer.",
  });

  const r404 = await route(makeContext("/api/bsky?mode=404", { waitUntil }));
  assert.equal(r404.status, 404);
  assert.deepEqual(await r404.json(), { error: "Not found upstream" });
  await Promise.all(waitUntil);
  assert.equal(memoryCache.store.has("https://threadshot.app/cache/err/404"), true);

  const r403 = await route(makeContext("/api/bsky?mode=403", { waitUntil }));
  assert.equal(r403.status, 403);
  assert.equal(memoryCache.store.has("https://threadshot.app/cache/err/403"), false);

  const r502 = await route(makeContext("/api/bsky?mode=err", { waitUntil }));
  assert.equal(r502.status, 502);
  assert.deepEqual(await r502.json(), { error: "Upstream did not answer." });
});

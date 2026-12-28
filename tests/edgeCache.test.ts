import assert from "node:assert/strict";
import { test } from "node:test";

import { edgeCached, isEdgeCacheable } from "../src/server/edgeCache.ts";

const withGlobalCaches = async (mock: unknown, fn: () => Promise<void>) => {
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, "caches");
  Object.defineProperty(globalThis, "caches", { value: mock, configurable: true, writable: true });
  try {
    await fn();
  } finally {
    if (descriptor) {
      Object.defineProperty(globalThis, "caches", descriptor);
    } else {
      delete (globalThis as { caches?: unknown }).caches;
    }
  }
};

test("isEdgeCacheable accepts positive s-maxage without disallowed directives", () => {
  assert.equal(isEdgeCacheable("public, max-age=300, s-maxage=3600"), true);
  assert.equal(isEdgeCacheable("public, max-age=120, s-maxage=600"), true);
  assert.equal(isEdgeCacheable("public, max-age=60, s-maxage=60"), true);
  assert.equal(isEdgeCacheable("S-MaxAge=60"), true);
  assert.equal(isEdgeCacheable('public, s-maxage="120"'), true);
});

test("isEdgeCacheable rejects s-maxage=0, leading zeros, invalid values, and private/no-store/no-cache", () => {
  assert.equal(isEdgeCacheable(null), false);
  assert.equal(isEdgeCacheable(undefined), false);
  assert.equal(isEdgeCacheable(""), false);
  assert.equal(isEdgeCacheable("public, max-age=60"), false);
  assert.equal(isEdgeCacheable("public, s-maxage=0"), false);
  assert.equal(isEdgeCacheable("public, s-maxage=00"), false);
  assert.equal(isEdgeCacheable("public, s-maxage=-5"), false);
  assert.equal(isEdgeCacheable("public, s-maxage=60.5"), false);
  assert.equal(isEdgeCacheable("public, s-maxage=abc"), false);
  assert.equal(isEdgeCacheable("public, s-maxage"), false);
  assert.equal(isEdgeCacheable("private, s-maxage=60"), false);
  assert.equal(isEdgeCacheable("Private, S-MaxAge=60"), false);
  assert.equal(isEdgeCacheable("private, no-store, s-maxage=60"), false);
  assert.equal(isEdgeCacheable("public, No-Store, s-maxage=60"), false);
  assert.equal(isEdgeCacheable("public, no-cache, s-maxage=60"), false);
  assert.equal(isEdgeCacheable('public, no-cache="Set-Cookie", s-maxage=60'), false);
});

test("edgeCached works when global caches is undefined", async () => {
  await withGlobalCaches(undefined, async () => {
    let calls = 0;
    const response = await edgeCached(
      { url: new URL("https://threadshot.app/api/x?id=1") },
      async () => {
        calls++;
        return new Response("ok", { headers: { "Cache-Control": "public, s-maxage=60" } });
      }
    );
    assert.equal(calls, 1);
    assert.equal(await response.text(), "ok");
  });
});

test("edgeCached serves cache hits and only caches valid s-maxage responses via waitUntil", async () => {
  const stored = new Map<string, Response>();
  const pending: Promise<unknown>[] = [];
  const mockCaches = {
    default: {
      async match(request: Request) {
        return stored.get(request.url);
      },
      async put(request: Request, response: Response) {
        stored.set(request.url, response);
      },
    },
  };

  await withGlobalCaches(mockCaches, async () => {
    const context = {
      url: new URL("https://threadshot.app/api/x?id=1"),
      locals: {
        cfContext: {
          waitUntil(promise: Promise<unknown>) {
            pending.push(promise);
          },
        },
      },
    };

    // Uncacheable response must not be stored.
    const uncacheable = await edgeCached(
      context,
      async () => new Response("secret", { headers: { "Cache-Control": "private, s-maxage=60" } })
    );
    await Promise.all(pending);
    assert.equal(await uncacheable.text(), "secret");
    assert.equal(stored.size, 0);

    // Cacheable response is stored and returned on the next call.
    let loads = 0;
    const first = await edgeCached(context, async () => {
      loads++;
      return new Response("cached-body", { headers: { "Cache-Control": "public, s-maxage=60" } });
    });
    await Promise.all(pending);
    assert.equal(loads, 1);
    assert.equal(await first.text(), "cached-body");
    assert.equal(stored.size, 1);

    const second = await edgeCached(context, async () => {
      loads++;
      return new Response("fresh-body", { headers: { "Cache-Control": "public, s-maxage=60" } });
    });
    assert.equal(loads, 1);
    assert.equal(await second.text(), "cached-body");
  });
});

test("edgeCached recovers from rejected cache.match, rejected cache.put, and missing waitUntil", async () => {
  const pending: Promise<unknown>[] = [];
  const mockCaches = {
    default: {
      async match() {
        throw new Error("cache read failed");
      },
      async put() {
        throw new Error("cache write failed");
      },
    },
  };

  await withGlobalCaches(mockCaches, async () => {
    // With waitUntil present, rejected cache.put is swallowed.
    const withWaitUntil = await edgeCached(
      {
        url: new URL("https://threadshot.app/api/x?id=2"),
        locals: {
          cfContext: {
            waitUntil(promise: Promise<unknown>) {
              pending.push(promise);
            },
          },
        },
      },
      async () => new Response("fallback-1", { headers: { "Cache-Control": "public, s-maxage=60" } })
    );
    await Promise.all(pending);
    assert.equal(await withWaitUntil.text(), "fallback-1");

    // Without cfContext/waitUntil, rejected cache.put still does not throw.
    const withoutWaitUntil = await edgeCached(
      { url: new URL("https://threadshot.app/api/x?id=3") },
      async () => new Response("fallback-2", { headers: { "Cache-Control": "public, s-maxage=60" } })
    );
    assert.equal(await withoutWaitUntil.text(), "fallback-2");
  });
});

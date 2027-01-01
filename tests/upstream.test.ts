import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { afterEach, test } from "node:test";

import { GENERIC_UPSTREAM_ERROR, sourceErrorResponse, withEdgeCache } from "../src/server/edgeCore.ts";
import { redditFetch } from "../src/server/reddit.ts";
import { APP_VERSION, readUpstreamJson, UpstreamError } from "../src/server/upstream.ts";

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

test("User-Agents name the release in package.json", () => {
  const { version } = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
  assert.equal(APP_VERSION, version);
});

test("readUpstreamJson parses application/json and +json responses", async () => {
  const plain = new Response('{"ok":true}', {
    headers: { "Content-Type": "application/json; charset=utf-8" },
  });
  assert.deepEqual(await readUpstreamJson(plain), { ok: true });

  const problem = new Response('{"title":"Problem"}', {
    headers: { "Content-Type": "application/problem+json" },
  });
  assert.deepEqual(await readUpstreamJson(problem), { title: "Problem" });
});

test("readUpstreamJson rejects non-JSON Content-Type and cancels body stream", async () => {
  let cancelled = false;
  const stream = new ReadableStream({
    start(controller) {
      controller.enqueue(new TextEncoder().encode("<html>challenge</html>"));
    },
    cancel() {
      cancelled = true;
    },
  });
  const htmlRes = new Response(stream, { headers: { "Content-Type": "text/html; charset=utf-8" } });
  await assert.rejects(
    readUpstreamJson(htmlRes, { message: "Bad upstream." }),
    (error: unknown) => error instanceof UpstreamError && error.status === 502 && error.message === "Bad upstream.",
  );
  assert.equal(cancelled, true);

  const missingType = new Response('{"ok":true}');
  await assert.rejects(
    readUpstreamJson(missingType),
    (error: unknown) => error instanceof UpstreamError && error.status === 502,
  );
});

test("readUpstreamJson rejects malformed JSON and oversized bodies", async () => {
  const malformed = new Response("{not-json", {
    headers: { "Content-Type": "application/json" },
  });
  await assert.rejects(
    readUpstreamJson(malformed, { message: "Unreadable JSON." }),
    (error: unknown) => error instanceof UpstreamError && error.status === 502 && error.message === "Unreadable JSON.",
  );

  let declaredCancelled = false;
  const declaredStream = new ReadableStream({
    start(controller) {
      controller.enqueue(new TextEncoder().encode('{"a":1}'));
    },
    cancel() {
      declaredCancelled = true;
    },
  });
  const declaredHuge = new Response(declaredStream, {
    headers: { "Content-Type": "application/json", "Content-Length": "1024" },
  });
  await assert.rejects(
    readUpstreamJson(declaredHuge, { maxBytes: 64 }),
    (error: unknown) => error instanceof UpstreamError && error.status === 502,
  );
  assert.equal(declaredCancelled, true);

  let streamedCancelled = false;
  const streamedHuge = new ReadableStream({
    start(controller) {
      controller.enqueue(new TextEncoder().encode('{"data":"' + "x".repeat(200) + '"}'));
    },
    cancel() {
      streamedCancelled = true;
    },
  });
  await assert.rejects(
    readUpstreamJson(new Response(streamedHuge, { headers: { "Content-Type": "application/json" } }), {
      maxBytes: 64,
    }),
    (error: unknown) => error instanceof UpstreamError && error.status === 502,
  );
  assert.equal(streamedCancelled, true);
});

test("sourceErrorResponse uses a generic 502 fallback instead of leaking Error.message", async () => {
  const leaked = sourceErrorResponse(new Error("TypeError: secret internal stack detail"));
  assert.equal(leaked.status, 502);
  assert.equal(leaked.headers.get("Cache-Control"), "no-store");
  assert.deepEqual(await leaked.json(), { error: GENERIC_UPSTREAM_ERROR });

  const customNoAnswer = sourceErrorResponse(new Error("internal"), "Custom fallback.");
  assert.equal(customNoAnswer.status, 502);
  assert.deepEqual(await customNoAnswer.json(), { error: "Custom fallback." });

  const upstream = sourceErrorResponse(new UpstreamError(404, "Not found."), "Ignored.", {
    404: { "Cache-Control": "public, max-age=60, s-maxage=60" },
  });
  assert.equal(upstream.status, 404);
  assert.equal(upstream.headers.get("Cache-Control"), "public, max-age=60, s-maxage=60");
  assert.deepEqual(await upstream.json(), { error: "Not found." });
});

test("withEdgeCache ignores cache.match and cache.put failures and still returns loaded response", async () => {
  const pending: Promise<unknown>[] = [];
  const brokenCache = {
    match: async () => {
      throw new Error("cache match failed");
    },
    put: async () => {
      throw new Error("cache put failed");
    },
  };
  const res = await withEdgeCache(
    brokenCache,
    (promise) => {
      pending.push(promise);
    },
    async () =>
      Response.json({ ok: true }, { headers: { "Cache-Control": "public, max-age=60, s-maxage=3600" } }),
    "https://threadshot.app/api/x?id=1",
  );
  await Promise.all(pending);
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { ok: true });
});

test("redditFetch rejects non-JSON and oversized OAuth token responses", async () => {
  globalThis.fetch = async () =>
    new Response("<html>login error</html>", {
      status: 200,
      headers: { "Content-Type": "text/html" },
    });
  await assert.rejects(
    redditFetch("/r/test/comments/abc/.json", { clientId: "nonjson-client-id" }),
    (error: unknown) => error instanceof UpstreamError && error.status === 502,
  );

  globalThis.fetch = async () =>
    new Response('{"access_token":"' + "a".repeat(80 * 1024) + '"}', {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  await assert.rejects(
    redditFetch("/r/test/comments/abc/.json", { clientId: "oversized-client-id" }),
    (error: unknown) => error instanceof UpstreamError && error.status === 502,
  );
});

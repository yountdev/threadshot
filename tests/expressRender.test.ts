import assert from "node:assert/strict";
import { test } from "node:test";

import { EXPRESS_QUOTA, type QuotaStore } from "../src/server/exportQuota.ts";
import { runExpressWithQuota } from "../src/server/expressCore.ts";
import {
  decodeBase64Chunked,
  decodeDataUrl,
  MAX_RENDER_PNG_BYTES,
  PNG_DATA_PREFIX,
  RenderError,
} from "../src/server/expressRender.ts";

const memoryStore = (): QuotaStore & { data: Map<string, string> } => {
  const data = new Map<string, string>();
  return {
    data,
    get: async (key) => data.get(key) ?? null,
    put: async (key, value) => {
      data.set(key, value);
    },
  };
};

test("decodeDataUrl decodes base64 payloads and matches chunked fallback", () => {
  const sample = new Uint8Array(120_000);
  for (let i = 0; i < sample.length; i++) {
    sample[i] = (i * 31) & 0xff;
  }
  const encoded = Buffer.from(sample).toString("base64");
  const decoded = decodeDataUrl(`${PNG_DATA_PREFIX}${encoded}`, PNG_DATA_PREFIX, MAX_RENDER_PNG_BYTES);
  const fallback = decodeBase64Chunked(encoded);
  assert.ok(decoded);
  assert.deepEqual(decoded, sample);
  assert.deepEqual(fallback, sample);
});

test("decodeDataUrl uses Uint8Array.fromBase64 when available and falls back when absent", () => {
  const sample = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3, 4]);
  const encoded = Buffer.from(sample).toString("base64");
  const dataUrl = `${PNG_DATA_PREFIX}${encoded}`;

  const ctor = Uint8Array as typeof Uint8Array & {
    fromBase64?: (value: string) => Uint8Array<ArrayBuffer>;
  };
  const original = ctor.fromBase64;
  try {
    let called = false;
    ctor.fromBase64 = (value: string) => {
      called = true;
      return new Uint8Array(Buffer.from(value, "base64"));
    };
    const nativeResult = decodeDataUrl(dataUrl, PNG_DATA_PREFIX, MAX_RENDER_PNG_BYTES);
    assert.equal(called, true);
    assert.deepEqual(nativeResult, sample);

    ctor.fromBase64 = undefined;
    const fallbackResult = decodeDataUrl(dataUrl, PNG_DATA_PREFIX, MAX_RENDER_PNG_BYTES);
    assert.deepEqual(fallbackResult, sample);
  } finally {
    ctor.fromBase64 = original;
  }
});

test("decodeDataUrl enforces MAX_RENDER_PNG_BYTES and rejects invalid data URLs", () => {
  const small = Buffer.from(new Uint8Array(16)).toString("base64");
  assert.equal(decodeDataUrl(`${PNG_DATA_PREFIX}${small}`, PNG_DATA_PREFIX, 15), null);
  assert.ok(decodeDataUrl(`${PNG_DATA_PREFIX}${small}`, PNG_DATA_PREFIX, 16));
  assert.equal(decodeDataUrl("data:image/jpeg;base64,AAAA", PNG_DATA_PREFIX, MAX_RENDER_PNG_BYTES), null);
  assert.equal(decodeDataUrl(`${PNG_DATA_PREFIX}!!!invalid!!!`, PNG_DATA_PREFIX, MAX_RENDER_PNG_BYTES), null);
  assert.equal(decodeDataUrl(`${PNG_DATA_PREFIX}`, PNG_DATA_PREFIX, MAX_RENDER_PNG_BYTES), null);

  // Exceeding 15 MiB encoded length is rejected before decoding.
  const overLimit = `${PNG_DATA_PREFIX}${"A".repeat(Math.ceil((MAX_RENDER_PNG_BYTES * 4) / 3) + 8)}`;
  assert.equal(decodeDataUrl(overLimit, PNG_DATA_PREFIX, MAX_RENDER_PNG_BYTES), null);
});

test("runExpressWithQuota does not spend quota when render fails", async () => {
  const store = memoryStore();
  const now = new Date("2026-11-30T12:00:00Z");
  const outcome = await runExpressWithQuota({
    store,
    userId: "user-1",
    visitor: "203.0.113.10",
    now,
    render: async () => {
      throw new RenderError("The post took too long to load. Try again.");
    },
  });
  assert.equal(outcome.status, "render-error");
  assert.equal(store.data.size, 0);
});

test("runExpressWithQuota spends quota only after render succeeds", async () => {
  const store = memoryStore();
  const now = new Date("2026-11-30T12:00:00Z");
  let storeSizeDuringRender = -1;
  const outcome = await runExpressWithQuota({
    store,
    userId: "user-1",
    visitor: "203.0.113.10",
    now,
    render: async () => {
      storeSizeDuringRender = store.data.size;
      return { bytes: new Uint8Array([1, 2, 3]), name: "out.png" };
    },
  });
  assert.equal(storeSizeDuringRender, 0);
  assert.equal(outcome.status, "ok");
  assert.equal(store.data.get("express:2026-11-30"), "1");
  assert.equal(store.data.get("express:2026-11-30:user:user-1"), "1");
  assert.equal(store.data.size, 3);
});

test("runExpressWithQuota rejects exhausted accounts before rendering", async () => {
  const store = memoryStore();
  const now = new Date("2026-11-30T12:00:00Z");
  store.data.set("express:2026-11-30:user:user-1", String(EXPRESS_QUOTA.account));
  let rendered = false;
  const outcome = await runExpressWithQuota({
    store,
    userId: "user-1",
    visitor: "203.0.113.10",
    now,
    render: async () => {
      rendered = true;
      return "should-not-run";
    },
  });
  assert.equal(rendered, false);
  assert.equal(outcome.status, "quota");
  if (outcome.status === "quota") {
    assert.equal(outcome.quota.reason, "account");
  }
});

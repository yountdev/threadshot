import assert from "node:assert/strict";
import { gzipSync } from "node:zlib";
import { test } from "node:test";

import {
  clearThreadFragment,
  decodeThreadJson,
  type FragmentWindow,
} from "../src/lib/threadFragment.ts";
import { decodeThread } from "../src/lib/threadLink.ts";

const encode = (bytes: Uint8Array) => {
  let binary = "";
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
};

const encodeJson = (value: unknown, gzip = true) => {
  const bytes = new TextEncoder().encode(JSON.stringify(value));
  return encode(gzip ? gzipSync(bytes) : bytes);
};

const thread = [
  { kind: "Listing", data: { children: [{ kind: "t3", data: { id: "abc123" } }] } },
  { kind: "Listing", data: { children: [] } },
];

test("reads a plain or gzipped thread fragment", async () => {
  const json = new TextEncoder().encode(JSON.stringify(thread));
  assert.deepEqual(await decodeThreadJson(encode(json)), thread);
  assert.deepEqual(await decodeThreadJson(encode(gzipSync(json))), thread);
});

test("stops a gzip fragment once the decompressed thread is too large", async () => {
  const payload = Buffer.alloc(64, 0x61);
  await assert.rejects(
    () => decodeThreadJson(encode(gzipSync(payload)), 32),
    /too large/
  );
});

test("decodeThread accepts legacy raw thread arrays with empty users", async () => {
  assert.deepEqual(await decodeThread(encodeJson(thread)), {
    data: thread,
    users: {},
  });
});

test("decodeThread accepts { data, users } envelopes with valid https icons", async () => {
  const users = {
    t2_abc: "https://styles.redditmedia.com/t5_123/styles/profileIcon_abc.png?width=256",
  };
  assert.deepEqual(await decodeThread(encodeJson({ data: thread, users })), {
    data: thread,
    users,
  });
});

test("decodeThread defaults invalid or missing users fields to {}", async () => {
  assert.deepEqual(await decodeThread(encodeJson({ data: thread })), {
    data: thread,
    users: {},
  });
  assert.deepEqual(
    await decodeThread(encodeJson({ data: thread, users: { t2_bad: "javascript:alert(1)" } })),
    { data: thread, users: {} }
  );
  assert.deepEqual(
    await decodeThread(encodeJson({ data: thread, users: ["https://example.com/a.png"] })),
    { data: thread, users: {} }
  );
});

test("decodeThread rejects non-thread payloads", async () => {
  const missingPost = [{ kind: "Listing", data: { children: [{ kind: "t3" }] } }, thread[1]];
  await assert.rejects(() => decodeThread(encodeJson(missingPost)), /Not a Reddit thread/);
  await assert.rejects(
    () => decodeThread(encodeJson({ data: { not: "a thread" }, users: {} })),
    /Not a Reddit thread/
  );
  await assert.rejects(
    () => decodeThread(encodeJson({ hello: "world" })),
    /Not a Reddit thread/
  );
});

test("clearThreadFragment removes #t= while preserving pathname, search and history.state", () => {
  const calls: Array<{ state: unknown; title: string; url: string | URL | null | undefined }> = [];
  const state = { from: "shortcut" };
  const fakeWindow: FragmentWindow = {
    location: {
      pathname: "/generate",
      search: "?from=reddit&render=1",
      hash: "#t=abc123",
    },
    history: {
      state,
      replaceState(nextState, title, url) {
        calls.push({ state: nextState, title, url });
      },
    },
  };

  assert.equal(clearThreadFragment("#t=abc123", fakeWindow), true);
  assert.deepEqual(calls, [
    { state, title: "", url: "/generate?from=reddit&render=1" },
  ]);
});

test("clearThreadFragment skips unrelated or changed hashes", () => {
  let called = false;
  const fakeWindow: FragmentWindow = {
    location: {
      pathname: "/generate",
      search: "?from=reddit",
      hash: "#other",
    },
    history: {
      state: null,
      replaceState() {
        called = true;
      },
    },
  };

  assert.equal(clearThreadFragment("#other", fakeWindow), false);
  assert.equal(clearThreadFragment("#t=stale", fakeWindow), false);
  assert.equal(called, false);
});

test("clearThreadFragment ignores history.replaceState errors", () => {
  const fakeWindow: FragmentWindow = {
    location: {
      pathname: "/generate",
      search: "?from=reddit",
      hash: "#t=abc123",
    },
    history: {
      state: null,
      replaceState() {
        throw new Error("SecurityError");
      },
    },
  };

  assert.equal(clearThreadFragment("#t=abc123", fakeWindow), false);
});

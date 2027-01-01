import assert from "node:assert/strict";
import { test } from "node:test";

import {
  AccountCore,
  AccountError,
  createAccountState,
  errorMessage,
  type AccountAdapter,
} from "../src/lib/accountCore.ts";

const makeAdapter = (fetchImpl: typeof fetch): AccountAdapter => ({
  fetch: fetchImpl,
  origin: () => "https://threadshot.app",
  downloadBlob: () => {},
  rememberNeedsPasskey: () => {},
  startRegistration: async () => {
    throw new Error("unused");
  },
  startAuthentication: async () => {
    throw new Error("unused");
  },
});

const sharePayload = {
  sourceUrl: "https://x.com/user/status/42",
  title: "Multi-part thread",
  altText: "Alt text",
  exportId: "exp-1",
};

test("AccountError works under Node strip-only execution and formats with errorMessage", () => {
  const error = new AccountError("Payload too large", 413);
  assert.equal(error instanceof Error, true);
  assert.equal(error.status, 413);
  assert.equal(errorMessage(error), "Payload too large");
  assert.equal(errorMessage(new Error("internal")), "Something went wrong. Please try again.");
});

test("createShare uploads parts 2..N before part 1 and returns the public link", async () => {
  const calls: { method: string; url: string }[] = [];
  const core = new AccountCore(
    createAccountState(),
    makeAdapter(async (input, init) => {
      const url = String(input);
      const method = init?.method ?? "GET";
      calls.push({ method, url });
      if (method === "POST" && url === "/api/me/shares") {
        return new Response(JSON.stringify({ id: "abc123", expiresAt: 1000 }), { status: 200 });
      }
      if (method === "PUT" && url === "/api/me/shares/abc123/image") {
        return new Response(JSON.stringify({ expiresAt: 2000 }), { status: 200 });
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    })
  );

  const images = [
    new Blob(["p1"], { type: "image/png" }),
    new Blob(["p2"], { type: "image/png" }),
    new Blob(["p3"], { type: "image/png" }),
  ];
  const result = await core.createShare(sharePayload, images);

  assert.deepEqual(calls, [
    { method: "POST", url: "/api/me/shares" },
    { method: "PUT", url: "/api/me/shares/abc123/image?part=2" },
    { method: "PUT", url: "/api/me/shares/abc123/image?part=3" },
    { method: "PUT", url: "/api/me/shares/abc123/image" },
  ]);
  assert.deepEqual(result, {
    id: "abc123",
    url: "https://threadshot.app/s/abc123",
    expiresAt: 2000,
    parts: 3,
  });
});

test("createShare deletes the pending share when part 2 upload returns HTTP 413 and rethrows the original error", async () => {
  const calls: { method: string; url: string }[] = [];
  const core = new AccountCore(
    createAccountState(),
    makeAdapter(async (input, init) => {
      const url = String(input);
      const method = init?.method ?? "GET";
      calls.push({ method, url });
      if (method === "POST" && url === "/api/me/shares") {
        return new Response(JSON.stringify({ id: "orphan-1", expiresAt: 1000 }), { status: 200 });
      }
      if (method === "PUT" && url === "/api/me/shares/orphan-1/image?part=2") {
        return new Response(JSON.stringify({ error: "Image is too large." }), { status: 413 });
      }
      if (method === "DELETE" && url === "/api/me/shares/orphan-1") {
        return new Response(null, { status: 204 });
      }
      throw new Error(`unexpected ${method} ${url}`);
    })
  );

  const images = [
    new Blob(["p1"], { type: "image/png" }),
    new Blob(["p2"], { type: "image/png" }),
  ];

  await assert.rejects(
    () => core.createShare(sharePayload, images),
    (error: unknown) => {
      assert.equal(error instanceof AccountError, true);
      assert.equal((error as AccountError).status, 413);
      assert.equal((error as AccountError).message, "Image is too large.");
      return true;
    }
  );

  assert.deepEqual(calls, [
    { method: "POST", url: "/api/me/shares" },
    { method: "PUT", url: "/api/me/shares/orphan-1/image?part=2" },
    { method: "DELETE", url: "/api/me/shares/orphan-1" },
  ]);
});

test("createShare preserves the original upload error even when cleanup DELETE fails", async () => {
  const calls: { method: string; url: string }[] = [];
  const core = new AccountCore(
    createAccountState(),
    makeAdapter(async (input, init) => {
      const url = String(input);
      const method = init?.method ?? "GET";
      calls.push({ method, url });
      if (method === "POST" && url === "/api/me/shares") {
        return new Response(JSON.stringify({ id: "orphan-2", expiresAt: 1000 }), { status: 200 });
      }
      if (method === "PUT" && url === "/api/me/shares/orphan-2/image") {
        return new Response(JSON.stringify({ error: "Server busy." }), { status: 503 });
      }
      if (method === "DELETE" && url === "/api/me/shares/orphan-2") {
        throw new Error("network down");
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    })
  );

  const images = [
    new Blob(["p1"], { type: "image/png" }),
    new Blob(["p2"], { type: "image/png" }),
  ];

  await assert.rejects(
    () => core.createShare(sharePayload, images),
    (error: unknown) => {
      assert.equal(error instanceof AccountError, true);
      assert.equal((error as AccountError).status, 503);
      assert.equal((error as AccountError).message, "Server busy.");
      return true;
    }
  );

  assert.deepEqual(calls, [
    { method: "POST", url: "/api/me/shares" },
    { method: "PUT", url: "/api/me/shares/orphan-2/image?part=2" },
    { method: "PUT", url: "/api/me/shares/orphan-2/image" },
    { method: "DELETE", url: "/api/me/shares/orphan-2" },
  ]);
});

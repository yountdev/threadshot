import assert from "node:assert/strict";
import { test } from "node:test";

import {
  parseUploadResponse,
  PHOTO_URL_MAX,
  resolveConfig,
  sniffImageType,
  validateUploadKey,
  validateUploadUrl,
} from "../src/server/photoUploadCore.ts";

test("validateUploadUrl takes https on a public host", () => {
  assert.deepEqual(validateUploadUrl(" https://photos.example.com/upload#x "), {
    ok: true,
    url: "https://photos.example.com/upload",
  });
});

test("validateUploadUrl allows http loopback only when allowLocal is enabled", () => {
  assert.equal(validateUploadUrl("http://localhost:8787/upload").ok, false);
  assert.equal(validateUploadUrl("http://127.0.0.1:8787/upload").ok, false);
  assert.equal(validateUploadUrl("http://localhost:8787/upload", { allowLocal: true }).ok, true);
  assert.equal(validateUploadUrl("http://127.0.0.1:8787/upload", { allowLocal: true }).ok, true);
  assert.equal(validateUploadUrl("http://photos.example.com/upload").ok, false);
  assert.equal(validateUploadUrl("http://photos.example.com/upload", { allowLocal: true }).ok, false);
});

test("validateUploadUrl enforces default HTTPS port and ownHost", () => {
  assert.deepEqual(validateUploadUrl("https://photos.example.com:443/upload"), {
    ok: true,
    url: "https://photos.example.com/upload",
  });
  assert.equal(validateUploadUrl("https://photos.example.com:8443/upload").ok, false);
  assert.equal(validateUploadUrl("https://photos.example.com:8443/upload", { allowLocal: true }).ok, false);
  assert.equal(validateUploadUrl("https://photos.example.com/upload", { ownHost: "photos.example.com" }).ok, false);
  assert.equal(validateUploadUrl("https://sub.myhost.org/upload", { ownHost: "myhost.org" }).ok, false);
  assert.equal(validateUploadUrl("https://photos.example.com/upload", { ownHost: "myhost.org" }).ok, true);
});

test("validateUploadUrl refuses private hosts, odd input and long URLs", () => {
  for (const raw of [
    "https://192.168.1.5/upload",
    "https://intranet.corp/upload",
    "https://app.workers.dev/upload",
    "https://user:pw@photos.example.com/upload",
    "ftp://photos.example.com/upload",
    "not a url",
    "",
    null,
    42,
    `https://photos.example.com/${"a".repeat(PHOTO_URL_MAX)}`,
  ]) {
    assert.equal(validateUploadUrl(raw).ok, false, String(raw));
  }
});

test("validateUploadKey takes printable keys only", () => {
  assert.deepEqual(validateUploadKey("  abc-123  "), { ok: true, key: "abc-123" });
  for (const raw of ["", "  ", "has space", "tab\tkey", "naïve", "a".repeat(201), null]) {
    assert.equal(validateUploadKey(raw).ok, false, String(raw));
  }
});

test("sniffImageType reads magic bytes", () => {
  const webp = new Uint8Array([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50]);
  assert.equal(sniffImageType(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])), "png");
  assert.equal(sniffImageType(new Uint8Array([0xff, 0xd8, 0xff, 0xe0])), "jpeg");
  assert.equal(sniffImageType(new TextEncoder().encode("GIF89a")), "gif");
  assert.equal(sniffImageType(new TextEncoder().encode("GIF87a")), "gif");
  assert.equal(sniffImageType(webp), "webp");
});

test("sniffImageType refuses everything else", () => {
  assert.equal(sniffImageType(new Uint8Array()), null);
  assert.equal(sniffImageType(new Uint8Array([0x89, 0x50])), null);
  assert.equal(sniffImageType(new TextEncoder().encode("GIF90a")), null);
  assert.equal(sniffImageType(new TextEncoder().encode("<svg></svg>")), null);
  assert.equal(sniffImageType(new Uint8Array([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x41, 0x56, 0x45])), null);
});

test("parseUploadResponse returns the link from SUCCESS", () => {
  assert.deepEqual(parseUploadResponse(200, "SUCCESS: https://host/img/abcd1234.png\n"), {
    ok: true,
    url: "https://host/img/abcd1234.png",
  });
});

test("parseUploadResponse refuses a bad SUCCESS", () => {
  for (const [status, body] of [
    [200, "SUCCESS: javascript:alert(1)"],
    [200, "SUCCESS: not a link"],
    [200, "SUCCESS: "],
    [200, "OK https://host/a.png"],
    [200, ""],
    [500, "SUCCESS: https://host/a.png"],
  ] as const) {
    assert.equal(parseUploadResponse(status, body).ok, false, `${status} ${body}`);
  }
});

test("parseUploadResponse passes on the service's ERR reason", () => {
  assert.deepEqual(parseUploadResponse(415, "ERR: Unsupported type\n"), {
    ok: false,
    message: "Unsupported type",
  });
  const empty = parseUploadResponse(502, "");
  assert.equal(empty.ok === false && empty.message.includes("502"), true);
});

test("resolveConfig prefers the account's values", () => {
  const env = { PHOTO_UPLOAD_URL: "https://photos.example.com/upload", PHOTO_UPLOAD_KEY: "server" };
  assert.deepEqual(resolveConfig({ url: "https://other.example.com/up", key: "mine" }, env), {
    url: "https://other.example.com/up",
    key: "mine",
    usingDefaultUrl: false,
    usingDefaultKey: false,
    defaultUrl: "https://photos.example.com/upload",
  });
});

test("resolveConfig falls back to the server defaults", () => {
  const env = { PHOTO_UPLOAD_URL: "https://photos.example.com/upload", PHOTO_UPLOAD_KEY: "server" };
  const expected = {
    url: "https://photos.example.com/upload",
    key: "server",
    usingDefaultUrl: true,
    usingDefaultKey: true,
    defaultUrl: "https://photos.example.com/upload",
  };
  assert.deepEqual(resolveConfig({ url: null, key: null }, env), expected);
  assert.deepEqual(resolveConfig(null, env), expected);
});

test("resolveConfig ignores an invalid stored URL and reports a missing key", () => {
  const config = resolveConfig(
    { url: "http://10.0.0.1/up", key: null },
    { PHOTO_UPLOAD_URL: "https://photos.example.com/upload" }
  );
  assert.equal(config.url, "https://photos.example.com/upload");
  assert.equal(config.key, null);
  assert.equal(resolveConfig(null, {}).url, null);
});

test("resolveConfig never sends the server key to the account's own URL", () => {
  const env = { PHOTO_UPLOAD_URL: "https://photos.example.com/upload", PHOTO_UPLOAD_KEY: "server" };
  const config = resolveConfig({ url: "https://other.example.com/up", key: null }, env);
  assert.equal(config.url, "https://other.example.com/up");
  assert.equal(config.key, null);
  assert.equal(config.usingDefaultKey, false);
});

test("resolveConfig keeps the server default from accounts that aren't allowed it", () => {
  const env = { PHOTO_UPLOAD_URL: "https://photos.example.com/up", PHOTO_UPLOAD_KEY: "server-key" };
  const blocked = resolveConfig({ url: null, key: null }, env, false);
  assert.equal(blocked.url, null);
  assert.equal(blocked.key, null);
  assert.equal(blocked.defaultUrl, null);
  const own = resolveConfig({ url: "https://mine.example.org/up", key: "mine" }, env, false);
  assert.equal(own.url, "https://mine.example.org/up");
  assert.equal(own.key, "mine");
  const admin = resolveConfig({ url: null, key: null }, env);
  assert.equal(admin.url, "https://photos.example.com/up");
  assert.equal(admin.key, "server-key");
  assert.equal(admin.defaultUrl, "https://photos.example.com/up");
});

test("resolveConfig forwards allowLocal and ownHost validation options", () => {
  const localUser = { url: "http://localhost:8787/upload", key: "dev" };
  assert.equal(resolveConfig(localUser, {}, false).url, null);
  assert.equal(resolveConfig(localUser, {}, false, { allowLocal: true }).url, "http://localhost:8787/upload");

  const customPortUser = { url: "https://photos.example.com:8443/upload", key: "mine" };
  assert.equal(resolveConfig(customPortUser, {}, false).url, null);

  const selfUser = { url: "https://myhost.org/upload", key: "mine" };
  assert.equal(resolveConfig(selfUser, {}, false, { ownHost: "myhost.org" }).url, null);
  assert.equal(resolveConfig(selfUser, {}, false, { ownHost: "other.org" }).url, "https://myhost.org/upload");
});

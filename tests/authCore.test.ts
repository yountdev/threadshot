import assert from "node:assert/strict";
import { test } from "node:test";

import {
  cleanPasskeyName,
  defaultPasskeyName,
  generateRecoveryCodes,
  hmacSha256Hex,
  normalizeRecoveryCode,
  recoveryCodeHashes,
  relyingParty,
  sanitizeSettings,
  sessionCookieName,
  sha256Hex,
} from "../src/server/authCore.ts";

test("recovery codes are ten distinct XXXXX-XXXXX codes without look-alike characters", () => {
  const codes = generateRecoveryCodes();
  assert.equal(codes.length, 10);
  assert.equal(new Set(codes).size, 10);
  for (const code of codes) {
    assert.match(code, /^[2-9A-HJ-NP-Z]{5}-[2-9A-HJ-NP-Z]{5}$/);
  }
});

test("a recovery code is accepted in any case, with or without spaces and dashes", () => {
  assert.equal(normalizeRecoveryCode("abcde-23456"), "ABCDE-23456");
  assert.equal(normalizeRecoveryCode(" ABCDE 23456 "), "ABCDE-23456");
  assert.equal(normalizeRecoveryCode("ABCDE23456"), "ABCDE-23456");
  assert.equal(normalizeRecoveryCode("ABCDE-2345"), null);
  assert.equal(normalizeRecoveryCode("ABCDE-23450"), null);
  assert.equal(normalizeRecoveryCode("OBCDE-23456"), null);
});

test("hashes are stable hex SHA-256", async () => {
  assert.equal(
    await sha256Hex("abc"),
    "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
  );
});

test("threadshot.app and dev.threadshot.app are separate relying parties", () => {
  assert.deepEqual(relyingParty(new URL("https://threadshot.app/api/x")), {
    rpID: "threadshot.app",
    origin: "https://threadshot.app",
  });
  assert.equal(relyingParty(new URL("https://dev.threadshot.app/")).rpID, "dev.threadshot.app");
  assert.equal(relyingParty(new URL("http://localhost:4321/")).rpID, "localhost");
  assert.equal(relyingParty(new URL("https://threadshot.app.evil.example/")).rpID, "threadshot.app.evil.example");
});

test("settings keep only saved options with plain values", () => {
  assert.deepEqual(
    sanitizeSettings({ theme: "dark", framePadding: 40, showDate: false, evil: "x", hideBots: { a: 1 } }),
    { theme: "dark", framePadding: 40, showDate: false }
  );
  assert.equal(sanitizeSettings(null), null);
  assert.equal(sanitizeSettings([1, 2]), null);
  assert.deepEqual(sanitizeSettings({ framePadding: Number.NaN }), {});
});

test("settings reject invalid option values while keeping valid ones", () => {
  assert.deepEqual(
    sanitizeSettings({
      redactStyle: '" onclick=x',
      theme: "hacked",
      fontSize: "huge",
      isCensorUsernames: true,
    }),
    { isCensorUsernames: true }
  );
});

test("sessionCookieName uses __Host- prefix only on HTTPS", () => {
  assert.equal(sessionCookieName(new URL("https://threadshot.app/api/auth/login-verify")), "__Host-ts_session");
  assert.equal(sessionCookieName(new URL("http://localhost:4321/api/auth/login-verify")), "ts_session");
});

test("passkey names are trimmed and capped", () => {
  assert.equal(cleanPasskeyName("  YubiKey   5C  "), "YubiKey 5C");
  assert.equal(cleanPasskeyName("   "), null);
  assert.equal(cleanPasskeyName(42), null);
  assert.equal(cleanPasskeyName("x".repeat(100))?.length, 60);
});

test("new passkeys get a name from the device or the key type", () => {
  assert.equal(defaultPasskeyName("Mozilla/5.0 (iPhone; CPU iPhone OS 26_0)", ["internal", "hybrid"]), "iPhone");
  assert.equal(defaultPasskeyName("Mozilla/5.0 (Macintosh; Intel Mac OS X)", ["usb", "nfc"]), "Security key");
  assert.equal(defaultPasskeyName("Mozilla/5.0 (Windows NT 10.0)"), "Windows");
  assert.equal(defaultPasskeyName("curl/8"), "Passkey");
});

test("recovery code hashes: HMAC first with a key, plain SHA-256 without", async () => {
  const code = "ABCDE-23456";
  assert.deepEqual(await recoveryCodeHashes(code), [await sha256Hex(code)]);
  assert.deepEqual(await recoveryCodeHashes(code, null), [await sha256Hex(code)]);
  const keyed = await recoveryCodeHashes(code, "secret-key");
  assert.equal(keyed.length, 2);
  assert.equal(keyed[1], await sha256Hex(code));
  assert.notEqual(keyed[0], keyed[1]);
  assert.notEqual(keyed[0], (await recoveryCodeHashes(code, "other-key"))[0]);
  // RFC 4231 test case 2.
  assert.equal(
    await hmacSha256Hex("Jefe", "what do ya want for nothing?"),
    "5bdcc146bf60754e6a042426089575c75a003f089d2739839dec58b964ec3843"
  );
});

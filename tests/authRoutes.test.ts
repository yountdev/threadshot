import assert from "node:assert/strict";
import { test } from "node:test";

import {
  HOST_SESSION_COOKIE,
  SESSION_COOKIE,
  hmacSha256Hex,
  sha256Hex,
} from "../src/server/authCore.ts";
import {
  handleDevLogin,
  handleLoginOptions,
  handleLoginVerify,
  handleLogout,
  handleRecover,
  handleRegisterOptions,
  handleRegisterVerify,
} from "../src/server/authHandlers.ts";
import { DEV_TEST_USER_ID } from "../src/server/devLoginCore.ts";
import { saveChallenge, sessionStatements } from "../src/server/accounts.ts";
import { createSqliteD1, createTestContext } from "./helpers/authHarness.ts";

const NOW = Date.UTC(2026, 11, 20, 15, 0, 0);
const DEV_SECRET = "s".repeat(40);

const seedUser = (harness: ReturnType<typeof createSqliteD1>, userId: string) => {
  harness.sqlite
    .prepare("INSERT INTO users (id, created_at, history_enabled, thumbnails_enabled) VALUES (?, ?, 1, 1)")
    .run(userId, NOW);
};

const seedPasskey = (
  harness: ReturnType<typeof createSqliteD1>,
  {
    id = "cred-1",
    userId = "user-1",
    publicKey = "AQID",
    counter = 5,
    transports = '["internal"]',
  }: { id?: string; userId?: string; publicKey?: string; counter?: number; transports?: string } = {}
) => {
  harness.sqlite
    .prepare(
      "INSERT INTO passkeys (id, user_id, public_key, counter, transports, backed_up, name, created_at) VALUES (?, ?, ?, ?, ?, 1, 'Mac', ?)"
    )
    .run(id, userId, publicKey, counter, transports, NOW);
};

const createSessionFor = async (harness: ReturnType<typeof createSqliteD1>, userId: string) => {
  const { token, statements } = await sessionStatements(harness.db, userId, NOW);
  await harness.db.batch(statements);
  return token;
};

// ---------------------------------------------------------------------------
// register-options
// ---------------------------------------------------------------------------

test("register-options enforces origin, rate limit, DB, mode guards, Turnstile, and saves challenge", async () => {
  const harness = createSqliteD1();
  try {
    const baseDeps = {
      db: harness.db,
      isRateLimited: async () => false,
      passesTurnstile: async () => true,
      now: () => NOW,
    };

    // Cross-origin -> 403
    const cross = createTestContext({
      url: "https://threadshot.app/api/auth/register-options",
      headers: { origin: "https://evil.example" },
    });
    assert.equal((await handleRegisterOptions(cross.context, baseDeps)).status, 403);

    // Rate limited -> 429
    const limited = createTestContext({ url: "https://threadshot.app/api/auth/register-options" });
    assert.equal(
      (await handleRegisterOptions(limited.context, { ...baseDeps, isRateLimited: async () => true })).status,
      429
    );

    // Missing DB -> 503
    const noDb = createTestContext({ url: "https://threadshot.app/api/auth/register-options" });
    assert.equal((await handleRegisterOptions(noDb.context, { ...baseDeps, db: null })).status, 503);

    // Signed-out mode=add -> 401
    const addAnon = createTestContext({
      url: "https://threadshot.app/api/auth/register-options",
      body: { mode: "add" },
    });
    assert.equal((await handleRegisterOptions(addAnon.context, baseDeps)).status, 401);

    // Signed-out failed Turnstile -> 400
    let turnstileArgs: [unknown, string | null] | null = null;
    const badTurnstile = createTestContext({
      url: "https://threadshot.app/api/auth/register-options",
      headers: { "cf-connecting-ip": "198.51.100.5" },
      body: { mode: "register", turnstileToken: "bad-tok" },
    });
    const badTsRes = await handleRegisterOptions(badTurnstile.context, {
      ...baseDeps,
      passesTurnstile: async (token, ip) => {
        turnstileArgs = [token, ip];
        return false;
      },
    });
    assert.equal(badTsRes.status, 400);
    assert.deepEqual(turnstileArgs, ["bad-tok", "198.51.100.5"]);

    // Signed-out register succeeds and stores a 'register' challenge
    const okReg = createTestContext({
      url: "https://threadshot.app/api/auth/register-options",
      body: { mode: "register", turnstileToken: "good-tok" },
    });
    const okRegRes = await handleRegisterOptions(okReg.context, baseDeps);
    assert.equal(okRegRes.status, 200);
    const regJson = (await okRegRes.json()) as { challengeId: string; options: { challenge: string; rp: { id: string } } };
    assert.equal(regJson.options.rp.id, "threadshot.app");
    const savedReg = harness.sqlite
      .prepare("SELECT kind, challenge, user_id FROM auth_challenges WHERE id = ?")
      .get(regJson.challengeId) as { kind: string; challenge: string; user_id: string };
    assert.equal(savedReg.kind, "register");
    assert.equal(savedReg.challenge, regJson.options.challenge);
    assert.ok(savedReg.user_id);

    // Signed-in mode=register -> 409
    seedUser(harness, "existing-user");
    seedPasskey(harness, { id: "cred-existing", userId: "existing-user" });
    const sessionToken = await createSessionFor(harness, "existing-user");

    const regWhileSignedIn = createTestContext({
      url: "https://threadshot.app/api/auth/register-options",
      body: { mode: "register" },
      cookies: { [HOST_SESSION_COOKIE]: sessionToken },
    });
    assert.equal((await handleRegisterOptions(regWhileSignedIn.context, baseDeps)).status, 409);

    // Signed-in mode=add skips Turnstile, excludes existing credentials, saves 'add' challenge
    let turnstileCalled = false;
    const okAdd = createTestContext({
      url: "https://threadshot.app/api/auth/register-options",
      body: { mode: "add" },
      cookies: { [HOST_SESSION_COOKIE]: sessionToken },
    });
    const okAddRes = await handleRegisterOptions(okAdd.context, {
      ...baseDeps,
      passesTurnstile: async () => {
        turnstileCalled = true;
        return false;
      },
    });
    assert.equal(okAddRes.status, 200);
    assert.equal(turnstileCalled, false);
    const addJson = (await okAddRes.json()) as {
      challengeId: string;
      options: { excludeCredentials?: { id: string }[] };
    };
    assert.deepEqual(
      addJson.options.excludeCredentials?.map((cred) => cred.id),
      ["cred-existing"]
    );
    const savedAdd = harness.sqlite
      .prepare("SELECT kind, user_id FROM auth_challenges WHERE id = ?")
      .get(addJson.challengeId) as { kind: string; user_id: string };
    assert.equal(savedAdd.kind, "add");
    assert.equal(savedAdd.user_id, "existing-user");
  } finally {
    harness.close();
  }
});

// ---------------------------------------------------------------------------
// register-verify
// ---------------------------------------------------------------------------

test("register-verify creates account, recovery codes, settings, and HTTPS/HTTP session cookie", async () => {
  const harness = createSqliteD1();
  try {
    const challengeId = await saveChallenge(harness.db, "chal-reg", "register", "new-user-1", NOW);
    const { context, setCalls } = createTestContext({
      url: "https://threadshot.app/api/auth/register-verify",
      headers: { "user-agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X)" },
      body: {
        challengeId,
        historyEnabled: true,
        settings: { theme: "dark", unknownKey: "drop-me" },
        response: { id: "cred-new-1" },
      },
    });

    const res = await handleRegisterVerify(context, {
      db: harness.db,
      isRateLimited: async () => false,
      recoveryCodeKey: "rec-key",
      now: () => NOW,
      verifyRegistrationResponse: (async () => ({
        verified: true,
        registrationInfo: {
          credential: {
            id: "cred-new-1",
            publicKey: new Uint8Array([1, 2, 3, 4]),
            counter: 0,
            transports: ["internal"],
          },
          credentialBackedUp: true,
        },
      })) as unknown as NonNullable<Parameters<typeof handleRegisterVerify>[1]["verifyRegistrationResponse"]>,
    });

    assert.equal(res.status, 200);
    const payload = (await res.json()) as { created: boolean; recoveryCodes: string[] };
    assert.equal(payload.created, true);
    assert.equal(payload.recoveryCodes.length, 10);

    // User, passkey, settings, recovery codes, and session all persisted.
    const user = harness.sqlite
      .prepare("SELECT history_enabled, thumbnails_enabled FROM users WHERE id = 'new-user-1'")
      .get() as { history_enabled: number; thumbnails_enabled: number };
    assert.deepEqual({ ...user }, { history_enabled: 1, thumbnails_enabled: 1 });

    const passkey = harness.sqlite
      .prepare("SELECT id, name, backed_up FROM passkeys WHERE user_id = 'new-user-1'")
      .get() as { id: string; name: string; backed_up: number };
    assert.deepEqual({ ...passkey }, { id: "cred-new-1", name: "Mac", backed_up: 1 });

    const settingsRow = harness.sqlite
      .prepare("SELECT settings FROM user_settings WHERE user_id = 'new-user-1'")
      .get() as { settings: string };
    assert.equal(settingsRow.settings, JSON.stringify({ theme: "dark" }));

    assert.equal(setCalls[0].name, HOST_SESSION_COOKIE);
    assert.equal(setCalls[0].options?.secure, true);

    // Reusing the same challenge fails with 400.
    const replay = createTestContext({
      url: "https://threadshot.app/api/auth/register-verify",
      body: { challengeId, response: { id: "cred-new-1" } },
    });
    const replayRes = await handleRegisterVerify(replay.context, {
      db: harness.db,
      isRateLimited: async () => false,
      now: () => NOW,
    });
    assert.equal(replayRes.status, 400);

    // HTTP localhost sets non-__Host- session cookie with secure: false.
    const httpChallengeId = await saveChallenge(harness.db, "chal-http", "register", "new-user-http", NOW);
    const httpCtx = createTestContext({
      url: "http://localhost:4321/api/auth/register-verify",
      body: { challengeId: httpChallengeId, historyEnabled: false, response: { id: "cred-http" } },
    });
    const httpRes = await handleRegisterVerify(httpCtx.context, {
      db: harness.db,
      isRateLimited: async () => false,
      now: () => NOW,
      verifyRegistrationResponse: (async () => ({
        verified: true,
        registrationInfo: {
          credential: {
            id: "cred-http",
            publicKey: new Uint8Array([9, 8, 7]),
            counter: 0,
            transports: ["usb"],
          },
          credentialBackedUp: false,
        },
      })) as unknown as NonNullable<Parameters<typeof handleRegisterVerify>[1]["verifyRegistrationResponse"]>,
    });
    assert.equal(httpRes.status, 200);
    assert.equal(httpCtx.setCalls[0].name, SESSION_COOKIE);
    assert.equal(httpCtx.setCalls[0].options?.secure, false);
  } finally {
    harness.close();
  }
});

test("register-verify rejects cross-tab register race with 409 and preserves existing session", async () => {
  const harness = createSqliteD1();
  try {
    // Tab A starts registration while signed out.
    const regOptCtx = createTestContext({
      url: "https://threadshot.app/api/auth/register-options",
      body: { mode: "register" },
    });
    const optRes = await handleRegisterOptions(regOptCtx.context, {
      db: harness.db,
      isRateLimited: async () => false,
      passesTurnstile: async () => true,
      now: () => NOW,
    });
    assert.equal(optRes.status, 200);
    const { challengeId } = (await optRes.json()) as { challengeId: string };

    // Tab B signs into an existing account before Tab A finishes verification.
    seedUser(harness, "tab-b-user");
    const existingToken = await createSessionFor(harness, "tab-b-user");

    // Tab A submits register-verify carrying Tab B's active session cookie.
    const verifyCtx = createTestContext({
      url: "https://threadshot.app/api/auth/register-verify",
      cookies: { [HOST_SESSION_COOKIE]: existingToken },
      body: { challengeId, response: { id: "cred-tab-a" } },
    });
    let verifyCalled = false;
    const verifyRes = await handleRegisterVerify(verifyCtx.context, {
      db: harness.db,
      isRateLimited: async () => false,
      now: () => NOW,
      verifyRegistrationResponse: (async () => {
        verifyCalled = true;
        return { verified: true };
      }) as unknown as NonNullable<Parameters<typeof handleRegisterVerify>[1]["verifyRegistrationResponse"]>,
    });

    assert.equal(verifyRes.status, 409);
    assert.equal(verifyCalled, false);
    // Existing session cookie and DB session remain completely untouched.
    assert.equal(verifyCtx.setCalls.length, 0);
    assert.equal(verifyCtx.deleteCalls.length, 0);
    assert.equal(verifyCtx.cookieStore.get(HOST_SESSION_COOKIE), existingToken);

    const users = harness.sqlite.prepare("SELECT id FROM users").all() as { id: string }[];
    assert.deepEqual(
      users.map((row) => row.id),
      ["tab-b-user"]
    );
    const sessionRow = harness.sqlite
      .prepare("SELECT user_id FROM sessions WHERE id = ?")
      .get(await sha256Hex(existingToken)) as { user_id: string } | undefined;
    assert.equal(sessionRow?.user_id, "tab-b-user");
  } finally {
    harness.close();
  }
});

test("register-verify returns 409 on duplicate passkeys.id in both add and register flows", async () => {
  const harness = createSqliteD1();
  try {
    seedUser(harness, "user-existing");
    seedPasskey(harness, { id: "dup-cred-id", userId: "user-existing" });
    const sessionToken = await createSessionFor(harness, "user-existing");

    const mockVerify = (async () => ({
      verified: true,
      registrationInfo: {
        credential: {
          id: "dup-cred-id",
          publicKey: new Uint8Array([1, 2, 3]),
          counter: 0,
          transports: ["internal"],
        },
        credentialBackedUp: false,
      },
    })) as unknown as NonNullable<Parameters<typeof handleRegisterVerify>[1]["verifyRegistrationResponse"]>;

    // 1) Duplicate credential.id during 'add' flow -> 409
    const addChallengeId = await saveChallenge(harness.db, "chal-add", "add", "user-existing", NOW);
    const addCtx = createTestContext({
      url: "https://threadshot.app/api/auth/register-verify",
      cookies: { [HOST_SESSION_COOKIE]: sessionToken },
      body: { challengeId: addChallengeId, response: { id: "dup-cred-id" } },
    });
    const addRes = await handleRegisterVerify(addCtx.context, {
      db: harness.db,
      isRateLimited: async () => false,
      now: () => NOW,
      verifyRegistrationResponse: mockVerify,
    });
    assert.equal(addRes.status, 409);
    const addBody = (await addRes.json()) as { error: string };
    assert.match(addBody.error, /already registered/i);

    // 2) Duplicate credential.id during 'register' flow -> 409 and rolls back new user/session
    const regChallengeId = await saveChallenge(harness.db, "chal-reg-dup", "register", "user-rolled-back", NOW);
    const regCtx = createTestContext({
      url: "https://threadshot.app/api/auth/register-verify",
      body: { challengeId: regChallengeId, response: { id: "dup-cred-id" } },
    });
    const regRes = await handleRegisterVerify(regCtx.context, {
      db: harness.db,
      isRateLimited: async () => false,
      now: () => NOW,
      verifyRegistrationResponse: mockVerify,
    });
    assert.equal(regRes.status, 409);
    const regBody = (await regRes.json()) as { error: string };
    assert.match(regBody.error, /already registered/i);
    assert.equal(regCtx.setCalls.length, 0);

    // Ensure the failed register batch rolled back the user row.
    const orphanUser = harness.sqlite
      .prepare("SELECT id FROM users WHERE id = 'user-rolled-back'")
      .get();
    assert.equal(orphanUser, undefined);
  } finally {
    harness.close();
  }
});

test("register-verify enforces add auth guard, verification errors, and 503 on unexpected DB error", async () => {
  const harness = createSqliteD1();
  try {
    seedUser(harness, "user-a");

    // add challenge without matching signed-in session -> 401
    const addChal = await saveChallenge(harness.db, "chal-add-unauth", "add", "user-a", NOW);
    const unauthCtx = createTestContext({
      url: "https://threadshot.app/api/auth/register-verify",
      body: { challengeId: addChal, response: {} },
    });
    assert.equal(
      (
        await handleRegisterVerify(unauthCtx.context, {
          db: harness.db,
          isRateLimited: async () => false,
          now: () => NOW,
        })
      ).status,
      401
    );

    // WebAuthn verification throwing -> 400
    const badChal = await saveChallenge(harness.db, "chal-bad", "register", "user-b", NOW);
    const badCtx = createTestContext({
      url: "https://threadshot.app/api/auth/register-verify",
      body: { challengeId: badChal, response: {} },
    });
    assert.equal(
      (
        await handleRegisterVerify(badCtx.context, {
          db: harness.db,
          isRateLimited: async () => false,
          now: () => NOW,
          verifyRegistrationResponse: async () => {
            throw new Error("bad attestation");
          },
        })
      ).status,
      400
    );

    // Non-duplicate DB error -> 503
    const errChal = await saveChallenge(harness.db, "chal-err", "register", "user-c", NOW);
    harness.setFailureHook((sql) => {
      if (sql.includes("INSERT INTO users")) {
        throw new Error("D1_ERROR: storage overloaded");
      }
    });
    const errCtx = createTestContext({
      url: "https://threadshot.app/api/auth/register-verify",
      body: { challengeId: errChal, response: {} },
    });
    assert.equal(
      (
        await handleRegisterVerify(errCtx.context, {
          db: harness.db,
          isRateLimited: async () => false,
          now: () => NOW,
          verifyRegistrationResponse: (async () => ({
            verified: true,
            registrationInfo: {
              credential: {
                id: "cred-c",
                publicKey: new Uint8Array([1]),
                counter: 0,
                transports: [],
              },
              credentialBackedUp: false,
            },
          })) as unknown as NonNullable<Parameters<typeof handleRegisterVerify>[1]["verifyRegistrationResponse"]>,
        })
      ).status,
      503
    );
  } finally {
    harness.close();
  }
});

// ---------------------------------------------------------------------------
// login-options & login-verify
// ---------------------------------------------------------------------------

test("login-options enforces origin, rate limit, DB, and saves a login challenge", async () => {
  const harness = createSqliteD1();
  try {
    const baseDeps = {
      db: harness.db,
      isRateLimited: async () => false,
      now: () => NOW,
    };

    const cross = createTestContext({
      url: "https://threadshot.app/api/auth/login-options",
      headers: { origin: "https://other.example" },
    });
    assert.equal((await handleLoginOptions(cross.context, baseDeps)).status, 403);

    const limited = createTestContext({ url: "https://threadshot.app/api/auth/login-options" });
    assert.equal(
      (await handleLoginOptions(limited.context, { ...baseDeps, isRateLimited: async () => true })).status,
      429
    );

    const noDb = createTestContext({ url: "https://threadshot.app/api/auth/login-options" });
    assert.equal((await handleLoginOptions(noDb.context, { ...baseDeps, db: null })).status, 503);

    const ok = createTestContext({ url: "https://threadshot.app/api/auth/login-options" });
    const res = await handleLoginOptions(ok.context, baseDeps);
    assert.equal(res.status, 200);
    const body = (await res.json()) as { challengeId: string; options: { challenge: string; rpId: string } };
    assert.equal(body.options.rpId, "threadshot.app");
    const row = harness.sqlite
      .prepare("SELECT kind, challenge, user_id FROM auth_challenges WHERE id = ?")
      .get(body.challengeId) as { kind: string; challenge: string; user_id: string | null };
    assert.deepEqual({ ...row }, { kind: "login", challenge: body.options.challenge, user_id: null });
  } finally {
    harness.close();
  }
});

test("login-verify updates passkey counter and creates session atomically, rolling back counter on batch failure", async () => {
  const harness = createSqliteD1();
  try {
    seedUser(harness, "user-login");
    seedPasskey(harness, { id: "cred-login", userId: "user-login", counter: 7 });

    const mockVerify = (async () => ({
      verified: true,
      authenticationInfo: { newCounter: 8 },
    })) as unknown as NonNullable<Parameters<typeof handleLoginVerify>[1]["verifyAuthenticationResponse"]>;

    // 1) Simulate failure on INSERT INTO sessions inside db.batch -> counter must remain 7!
    const failChalId = await saveChallenge(harness.db, "chal-login-fail", "login", null, NOW);
    harness.setFailureHook((sql) => {
      if (sql.includes("INSERT INTO sessions")) {
        throw new Error("D1_ERROR: session insert failed");
      }
    });

    const failCtx = createTestContext({
      url: "https://threadshot.app/api/auth/login-verify",
      body: { challengeId: failChalId, response: { id: "cred-login" } },
    });
    const failRes = await handleLoginVerify(failCtx.context, {
      db: harness.db,
      isRateLimited: async () => false,
      now: () => NOW,
      verifyAuthenticationResponse: mockVerify,
    });
    assert.equal(failRes.status, 503);
    assert.equal(failCtx.setCalls.length, 0);

    const afterFail = harness.sqlite
      .prepare("SELECT counter, last_used_at FROM passkeys WHERE id = 'cred-login'")
      .get() as { counter: number; last_used_at: number | null };
    assert.deepEqual({ ...afterFail }, { counter: 7, last_used_at: null });

    // 2) Clear failure hook -> counter advances to 8 and session is created atomically.
    harness.setFailureHook(null);
    const okChalId = await saveChallenge(harness.db, "chal-login-ok", "login", null, NOW + 1000);
    const okCtx = createTestContext({
      url: "https://threadshot.app/api/auth/login-verify",
      body: { challengeId: okChalId, response: { id: "cred-login" } },
    });
    const okRes = await handleLoginVerify(okCtx.context, {
      db: harness.db,
      isRateLimited: async () => false,
      now: () => NOW + 1000,
      verifyAuthenticationResponse: mockVerify,
    });
    assert.equal(okRes.status, 200);
    assert.deepEqual(await okRes.json(), { signedIn: true });
    assert.equal(okCtx.setCalls.length, 1);
    assert.equal(okCtx.setCalls[0].name, HOST_SESSION_COOKIE);

    const afterOk = harness.sqlite
      .prepare("SELECT counter, last_used_at FROM passkeys WHERE id = 'cred-login'")
      .get() as { counter: number; last_used_at: number | null };
    assert.deepEqual({ ...afterOk }, { counter: 8, last_used_at: NOW + 1000 });

    const sessions = harness.sqlite
      .prepare("SELECT user_id FROM sessions WHERE user_id = 'user-login'")
      .all() as { user_id: string }[];
    assert.equal(sessions.length, 1);

    // 3) Unknown passkey & wrong challenge kind -> 400.
    const unknownChal = await saveChallenge(harness.db, "chal-unknown", "login", null, NOW);
    const unknownCtx = createTestContext({
      url: "https://threadshot.app/api/auth/login-verify",
      body: { challengeId: unknownChal, response: { id: "does-not-exist" } },
    });
    assert.equal(
      (
        await handleLoginVerify(unknownCtx.context, {
          db: harness.db,
          isRateLimited: async () => false,
          now: () => NOW,
        })
      ).status,
      400
    );

    const regChal = await saveChallenge(harness.db, "chal-wrong-kind", "register", "user-login", NOW);
    const wrongKindCtx = createTestContext({
      url: "https://threadshot.app/api/auth/login-verify",
      body: { challengeId: regChal, response: { id: "cred-login" } },
    });
    assert.equal(
      (
        await handleLoginVerify(wrongKindCtx.context, {
          db: harness.db,
          isRateLimited: async () => false,
          now: () => NOW,
        })
      ).status,
      400
    );
  } finally {
    harness.close();
  }
});

// ---------------------------------------------------------------------------
// recover
// ---------------------------------------------------------------------------

test("recover supports keyed HMAC and legacy SHA-256 hashes, revokes sessions/shortcut keys, and blocks reuse", async () => {
  const harness = createSqliteD1();
  try {
    const key = "recovery-hmac-key";
    seedUser(harness, "user-hmac");
    seedUser(harness, "user-legacy");

    const hmacCode = "ABCDE-23456";
    const legacyCode = "FGHJK-78923";

    harness.sqlite
      .prepare("INSERT INTO recovery_codes (code_hash, user_id) VALUES (?, ?)")
      .run(await hmacSha256Hex(key, hmacCode), "user-hmac");
    harness.sqlite
      .prepare("INSERT INTO recovery_codes (code_hash, user_id) VALUES (?, ?)")
      .run(await sha256Hex(legacyCode), "user-legacy");

    // Seed prior session and shortcut key for user-hmac.
    const oldToken = await createSessionFor(harness, "user-hmac");
    harness.sqlite
      .prepare("INSERT INTO shortcut_keys (key_hash, user_id, created_at) VALUES (?, ?, ?)")
      .run("old-shortcut-hash", "user-hmac", NOW - 5000);

    // Malformed code -> 400
    const malformed = createTestContext({
      url: "https://threadshot.app/api/auth/recover",
      body: { code: "not-a-code" },
    });
    assert.equal(
      (
        await handleRecover(malformed.context, {
          db: harness.db,
          isRateLimited: async () => false,
          recoveryCodeKey: key,
          now: () => NOW,
        })
      ).status,
      400
    );

    // 1) Keyed HMAC recovery succeeds (even lowercase with spaces), revokes prior session & shortcut key.
    const hmacCtx = createTestContext({
      url: "https://threadshot.app/api/auth/recover",
      body: { code: "abcde 23456" },
    });
    const hmacRes = await handleRecover(hmacCtx.context, {
      db: harness.db,
      isRateLimited: async () => false,
      recoveryCodeKey: key,
      now: () => NOW,
    });
    assert.equal(hmacRes.status, 200);
    assert.deepEqual(await hmacRes.json(), { signedIn: true, recovered: true });
    assert.equal(hmacCtx.setCalls[0].name, HOST_SESSION_COOKIE);

    const oldSession = harness.sqlite
      .prepare("SELECT id FROM sessions WHERE id = ?")
      .get(await sha256Hex(oldToken));
    assert.equal(oldSession, undefined);

    const remainingKeys = harness.sqlite
      .prepare("SELECT key_hash FROM shortcut_keys WHERE user_id = 'user-hmac'")
      .all();
    assert.equal(remainingKeys.length, 0);

    const newSessions = harness.sqlite
      .prepare("SELECT id FROM sessions WHERE user_id = 'user-hmac'")
      .all();
    assert.equal(newSessions.length, 1);

    // Reusing the consumed code fails with 400.
    const reuseCtx = createTestContext({
      url: "https://threadshot.app/api/auth/recover",
      body: { code: hmacCode },
    });
    assert.equal(
      (
        await handleRecover(reuseCtx.context, {
          db: harness.db,
          isRateLimited: async () => false,
          recoveryCodeKey: key,
          now: () => NOW + 1000,
        })
      ).status,
      400
    );

    // 2) Legacy SHA-256 recovery code succeeds via fallback lookup even when RECOVERY_CODE_KEY is set.
    const legacyCtx = createTestContext({
      url: "https://threadshot.app/api/auth/recover",
      body: { code: legacyCode },
    });
    const legacyRes = await handleRecover(legacyCtx.context, {
      db: harness.db,
      isRateLimited: async () => false,
      recoveryCodeKey: key,
      now: () => NOW,
    });
    assert.equal(legacyRes.status, 200);
    assert.deepEqual(await legacyRes.json(), { signedIn: true, recovered: true });
  } finally {
    harness.close();
  }
});

test("recover clears used_at in catch block when db.batch throws so the code remains usable", async () => {
  const harness = createSqliteD1();
  try {
    const key = "rollback-key";
    const code = "LMNPQ-23456";
    const hash = await hmacSha256Hex(key, code);
    seedUser(harness, "user-rb");
    harness.sqlite
      .prepare("INSERT INTO recovery_codes (code_hash, user_id) VALUES (?, ?)")
      .run(hash, "user-rb");

    harness.setFailureHook((sql) => {
      if (sql.includes("INSERT INTO sessions")) {
        throw new Error("D1_ERROR: batch failed");
      }
    });

    const failCtx = createTestContext({
      url: "https://threadshot.app/api/auth/recover",
      body: { code },
    });
    const failRes = await handleRecover(failCtx.context, {
      db: harness.db,
      isRateLimited: async () => false,
      recoveryCodeKey: key,
      now: () => NOW,
    });
    assert.equal(failRes.status, 503);
    assert.equal(failCtx.setCalls.length, 0);

    // Catch-block rollback restored used_at to NULL.
    const codeRow = harness.sqlite
      .prepare("SELECT used_at FROM recovery_codes WHERE code_hash = ?")
      .get(hash) as { used_at: number | null };
    assert.equal(codeRow.used_at, null);

    // Next attempt succeeds once DB recovers.
    harness.setFailureHook(null);
    const retryCtx = createTestContext({
      url: "https://threadshot.app/api/auth/recover",
      body: { code },
    });
    const retryRes = await handleRecover(retryCtx.context, {
      db: harness.db,
      isRateLimited: async () => false,
      recoveryCodeKey: key,
      now: () => NOW + 1000,
    });
    assert.equal(retryRes.status, 200);
  } finally {
    harness.close();
  }
});

// ---------------------------------------------------------------------------
// logout
// ---------------------------------------------------------------------------

test("logout deletes session on success and clears cookies even when D1 is missing or throws", async () => {
  const harness = createSqliteD1();
  try {
    seedUser(harness, "user-out");
    const token = await createSessionFor(harness, "user-out");

    // Cross-origin -> 403
    const cross = createTestContext({
      url: "https://threadshot.app/api/auth/logout",
      headers: { origin: "https://evil.example" },
    });
    assert.equal(
      (await handleLogout(cross.context, { db: harness.db, isRateLimited: async () => false })).status,
      403
    );

    // Rate limited -> 429
    const limited = createTestContext({ url: "https://threadshot.app/api/auth/logout" });
    assert.equal(
      (await handleLogout(limited.context, { db: harness.db, isRateLimited: async () => true })).status,
      429
    );

    // Normal logout deletes DB row and clears both HTTPS cookies.
    const okCtx = createTestContext({
      url: "https://threadshot.app/api/auth/logout",
      cookies: { [HOST_SESSION_COOKIE]: token },
    });
    const okRes = await handleLogout(okCtx.context, {
      db: harness.db,
      isRateLimited: async () => false,
    });
    assert.equal(okRes.status, 200);
    assert.deepEqual(await okRes.json(), { signedOut: true });
    assert.equal(okCtx.cookieStore.size, 0);
    assert.equal(
      harness.sqlite.prepare("SELECT id FROM sessions WHERE id = ?").get(await sha256Hex(token)),
      undefined
    );

    // D1 throwing still returns 200 and clears cookies.
    harness.setFailureHook(() => {
      throw new Error("D1 down");
    });
    const errCtx = createTestContext({
      url: "https://threadshot.app/api/auth/logout",
      cookies: { [HOST_SESSION_COOKIE]: "stale-tok" },
    });
    const errRes = await handleLogout(errCtx.context, {
      db: harness.db,
      isRateLimited: async () => false,
    });
    assert.equal(errRes.status, 200);
    assert.equal(errCtx.cookieStore.size, 0);
    assert.ok(errCtx.deleteCalls.some((call) => call.name === HOST_SESSION_COOKIE));

    // Missing DB still clears cookies.
    const noDbCtx = createTestContext({
      url: "http://localhost:4321/api/auth/logout",
      cookies: { [SESSION_COOKIE]: "local-tok" },
    });
    const noDbRes = await handleLogout(noDbCtx.context, {
      db: null,
      isRateLimited: async () => false,
    });
    assert.equal(noDbRes.status, 200);
    assert.equal(noDbCtx.cookieStore.size, 0);
  } finally {
    harness.close();
  }
});

// ---------------------------------------------------------------------------
// dev-login
// ---------------------------------------------------------------------------

test("dev-login enforces preview mode, rate limit, non-production host, bearer token, and creates dev user session", async () => {
  const harness = createSqliteD1();
  try {
    const baseDeps = {
      enabled: true,
      secret: DEV_SECRET,
      db: harness.db,
      isRateLimited: async () => false,
      now: () => NOW,
    };

    // Disabled (production build) -> 404
    const disabledCtx = createTestContext({
      url: "https://dev.threadshot.app/api/auth/dev-login",
      headers: { Authorization: `Bearer ${DEV_SECRET}` },
    });
    assert.equal((await handleDevLogin(disabledCtx.context, { ...baseDeps, enabled: false })).status, 404);

    // Rate limited -> 429
    const limitedCtx = createTestContext({
      url: "https://dev.threadshot.app/api/auth/dev-login",
      headers: { Authorization: `Bearer ${DEV_SECRET}` },
    });
    assert.equal(
      (await handleDevLogin(limitedCtx.context, { ...baseDeps, isRateLimited: async () => true })).status,
      429
    );

    // Production host -> 404
    const prodHostCtx = createTestContext({
      url: "https://threadshot.app/api/auth/dev-login",
      headers: { Authorization: `Bearer ${DEV_SECRET}` },
    });
    assert.equal((await handleDevLogin(prodHostCtx.context, baseDeps)).status, 404);

    // Wrong or missing bearer token -> 404
    const badTokenCtx = createTestContext({
      url: "https://dev.threadshot.app/api/auth/dev-login",
      headers: { Authorization: "Bearer wrong-token" },
    });
    assert.equal((await handleDevLogin(badTokenCtx.context, baseDeps)).status, 404);

    // Missing DB -> 503
    const noDbCtx = createTestContext({
      url: "https://dev.threadshot.app/api/auth/dev-login",
      headers: { Authorization: `Bearer ${DEV_SECRET}` },
    });
    assert.equal((await handleDevLogin(noDbCtx.context, { ...baseDeps, db: null })).status, 503);

    // Valid preview request creates dev-test-user and issues session cookie (idempotent on repeat).
    const okCtx = createTestContext({
      url: "https://dev.threadshot.app/api/auth/dev-login",
      headers: { Authorization: `Bearer ${DEV_SECRET}` },
    });
    const okRes = await handleDevLogin(okCtx.context, baseDeps);
    assert.equal(okRes.status, 200);
    assert.deepEqual(await okRes.json(), { signedIn: true, userId: DEV_TEST_USER_ID });
    assert.equal(okCtx.setCalls[0].name, HOST_SESSION_COOKIE);

    const okRes2 = await handleDevLogin(okCtx.context, baseDeps);
    assert.equal(okRes2.status, 200);

    const userRow = harness.sqlite
      .prepare("SELECT id, history_enabled FROM users WHERE id = ?")
      .get(DEV_TEST_USER_ID) as { id: string; history_enabled: number };
    assert.deepEqual({ ...userRow }, { id: DEV_TEST_USER_ID, history_enabled: 1 });
  } finally {
    harness.close();
  }
});

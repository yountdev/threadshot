import assert from "node:assert/strict";
import { test } from "node:test";

import {
  authLimited,
  clearSessionCookies,
  currentUserId,
  database,
  endSession,
  hasSessionCookie,
  isAllowedRequest,
  otherSessionsStatement,
  passesTurnstile,
  readSessionToken,
  recoveryCodeLookupHashes,
  recoveryCodeStatements,
  requireUser,
  sanitizedSettingsJson,
  saveChallenge,
  sessionStatements,
  setSessionCookie,
  startSession,
  takeChallenge,
  turnstileSiteKey,
} from "../src/server/accounts.ts";
import {
  CHALLENGE_SECONDS,
  HOST_SESSION_COOKIE,
  SESSION_COOKIE,
  hmacSha256Hex,
  sha256Hex,
} from "../src/server/authCore.ts";
import { limitVisitor, visitorOf } from "../src/server/edge.ts";
import { setEnvForTests } from "../src/server/workerEnv.ts";
import { createSqliteD1, createTestContext } from "./helpers/authHarness.ts";

const NOW = Date.UTC(2026, 11, 20, 12, 0, 0);

const seedUser = (harness: ReturnType<typeof createSqliteD1>, userId = "user-1") => {
  harness.sqlite
    .prepare("INSERT INTO users (id, created_at, history_enabled, thumbnails_enabled) VALUES (?, ?, 1, 1)")
    .run(userId, NOW);
};

test("isAllowedRequest enforces same-origin on mutations and fetch/referer rules on GET", () => {
  const postSame = createTestContext({ method: "POST", url: "https://threadshot.app/api/auth/logout" });
  assert.equal(isAllowedRequest(postSame.context), true);

  const postCross = createTestContext({
    method: "POST",
    url: "https://threadshot.app/api/auth/logout",
    headers: { origin: "https://dev.threadshot.app" },
  });
  assert.equal(isAllowedRequest(postCross.context), false);

  const postNoOrigin = createTestContext({
    method: "POST",
    url: "https://threadshot.app/api/auth/logout",
    sameOrigin: false,
  });
  assert.equal(isAllowedRequest(postNoOrigin.context), false);

  const getSameOriginFetch = createTestContext({
    method: "GET",
    url: "https://threadshot.app/api/me",
    headers: { "sec-fetch-site": "same-origin" },
  });
  assert.equal(isAllowedRequest(getSameOriginFetch.context), true);

  const getSameSiteFetch = createTestContext({
    method: "GET",
    url: "https://threadshot.app/api/me",
    headers: { "sec-fetch-site": "same-site" },
  });
  assert.equal(isAllowedRequest(getSameSiteFetch.context), false);

  const getCrossSiteFetch = createTestContext({
    method: "GET",
    url: "https://threadshot.app/api/me",
    headers: { "sec-fetch-site": "cross-site" },
  });
  assert.equal(isAllowedRequest(getCrossSiteFetch.context), false);

  const getSameReferer = createTestContext({
    method: "GET",
    url: "https://threadshot.app/api/me",
    headers: { referer: "https://threadshot.app/account" },
  });
  assert.equal(isAllowedRequest(getSameReferer.context), true);

  const getCrossReferer = createTestContext({
    method: "GET",
    url: "https://threadshot.app/api/me",
    headers: { referer: "https://evil.example/account" },
  });
  assert.equal(isAllowedRequest(getCrossReferer.context), false);

  const getBadReferer = createTestContext({
    method: "GET",
    url: "https://threadshot.app/api/me",
    headers: { referer: "not a url" },
  });
  assert.equal(isAllowedRequest(getBadReferer.context), false);
});

test("session cookies use __Host- prefix on HTTPS and plain cookie on HTTP", () => {
  const httpsCtx = createTestContext({ url: "https://threadshot.app/api/auth/login-verify" });
  setSessionCookie(httpsCtx.context, "tok-https");
  assert.equal(httpsCtx.setCalls.length, 1);
  assert.equal(httpsCtx.setCalls[0].name, HOST_SESSION_COOKIE);
  assert.equal(httpsCtx.setCalls[0].value, "tok-https");
  assert.equal(httpsCtx.setCalls[0].options?.secure, true);
  assert.equal(httpsCtx.setCalls[0].options?.httpOnly, true);
  assert.equal(httpsCtx.setCalls[0].options?.sameSite, "lax");
  // Setting on HTTPS also clears the legacy non-host cookie.
  assert.deepEqual(httpsCtx.deleteCalls, [{ name: SESSION_COOKIE, options: { path: "/" } }]);
  assert.equal(hasSessionCookie(httpsCtx.context.cookies), true);
  assert.equal(readSessionToken(httpsCtx.context.cookies), "tok-https");

  clearSessionCookies(httpsCtx.context.cookies, httpsCtx.context.url);
  assert.equal(hasSessionCookie(httpsCtx.context.cookies), false);
  assert.equal(readSessionToken(httpsCtx.context.cookies), null);
  assert.deepEqual(httpsCtx.deleteCalls.slice(-2), [
    { name: SESSION_COOKIE, options: { path: "/" } },
    { name: HOST_SESSION_COOKIE, options: { path: "/", secure: true } },
  ]);

  const httpCtx = createTestContext({ url: "http://localhost:4321/api/auth/login-verify" });
  setSessionCookie(httpCtx.context, "tok-http");
  assert.equal(httpCtx.setCalls.length, 1);
  assert.equal(httpCtx.setCalls[0].name, SESSION_COOKIE);
  assert.equal(httpCtx.setCalls[0].options?.secure, false);
  assert.equal(httpCtx.deleteCalls.length, 0);
  assert.equal(readSessionToken(httpCtx.context.cookies), "tok-http");

  clearSessionCookies(httpCtx.context.cookies, httpCtx.context.url);
  assert.deepEqual(httpCtx.deleteCalls, [{ name: SESSION_COOKIE, options: { path: "/" } }]);
});

test("startSession, currentUserId, otherSessionsStatement, and endSession manage D1 sessions", async () => {
  const harness = createSqliteD1();
  try {
    seedUser(harness, "u-1");
    // Insert an expired session and another live session.
    harness.sqlite
      .prepare("INSERT INTO sessions (id, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)")
      .run(await sha256Hex("expired-tok"), "u-1", NOW - 10_000, NOW - 1);
    harness.sqlite
      .prepare("INSERT INTO sessions (id, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)")
      .run(await sha256Hex("other-browser-tok"), "u-1", NOW - 5_000, NOW + 100_000);

    const { context, cookieStore } = createTestContext({ url: "https://threadshot.app/api/auth/login-verify" });
    await startSession(harness.db, context, "u-1", NOW);

    const activeToken = cookieStore.get(HOST_SESSION_COOKIE);
    assert.ok(activeToken);
    assert.equal(await currentUserId(harness.db, context, NOW), "u-1");

    // Expired session was pruned; other browser + new session remain.
    const rowsBefore = harness.sqlite.prepare("SELECT id FROM sessions WHERE user_id = 'u-1'").all() as {
      id: string;
    }[];
    assert.equal(rowsBefore.length, 2);

    // Sign out other browsers while keeping this session.
    await (await otherSessionsStatement(harness.db, context, "u-1")).run();
    const rowsAfterOther = harness.sqlite
      .prepare("SELECT id FROM sessions WHERE user_id = 'u-1'")
      .all() as { id: string }[];
    assert.deepEqual(
      rowsAfterOther.map((row) => row.id),
      [await sha256Hex(activeToken)]
    );

    // Expired check returns null once past expires_at.
    assert.equal(await currentUserId(harness.db, context, NOW + 61 * 24 * 60 * 60 * 1000), null);

    // End current session deletes row and clears cookies.
    await endSession(harness.db, context);
    assert.equal(cookieStore.size, 0);
    const rowsFinal = harness.sqlite.prepare("SELECT id FROM sessions WHERE user_id = 'u-1'").all();
    assert.equal(rowsFinal.length, 0);
  } finally {
    harness.close();
  }
});

test("saveChallenge and takeChallenge enforce single-use consumption and expiry", async () => {
  const harness = createSqliteD1();
  try {
    // Seed an already-expired challenge that saveChallenge should clean up.
    harness.sqlite
      .prepare(
        "INSERT INTO auth_challenges (id, challenge, kind, user_id, expires_at) VALUES (?, ?, ?, ?, ?)"
      )
      .run("stale-id", "stale-challenge", "login", null, NOW - 1);

    const id = await saveChallenge(harness.db, "fresh-challenge", "register", "u-new", NOW);
    const staleRow = harness.sqlite.prepare("SELECT id FROM auth_challenges WHERE id = 'stale-id'").get();
    assert.equal(staleRow, undefined);

    // Non-string id returns null.
    assert.equal(await takeChallenge(harness.db, 123, NOW), null);

    // First take succeeds and deletes the challenge.
    const taken = await takeChallenge(harness.db, id, NOW + 1000);
    assert.ok(taken);
    assert.equal(taken.challenge, "fresh-challenge");
    assert.equal(taken.kind, "register");
    assert.equal(taken.user_id, "u-new");

    // Second take returns null (single-use).
    assert.equal(await takeChallenge(harness.db, id, NOW + 1000), null);

    // Expired challenge is deleted and returns null.
    const expiredId = await saveChallenge(harness.db, "will-expire", "login", null, NOW);
    assert.equal(
      await takeChallenge(harness.db, expiredId, NOW + CHALLENGE_SECONDS * 1000),
      null
    );
    const remaining = harness.sqlite.prepare("SELECT id FROM auth_challenges WHERE id = ?").get(expiredId);
    assert.equal(remaining, undefined);
  } finally {
    harness.close();
  }
});

test("recoveryCodeLookupHashes and recoveryCodeStatements use HMAC when key is set", async () => {
  const harness = createSqliteD1();
  try {
    seedUser(harness, "u-rec");
    const key = "recovery-secret-key";

    const keyedHashes = await recoveryCodeLookupHashes("ABCDE-23456", key);
    assert.deepEqual(keyedHashes, [
      await hmacSha256Hex(key, "ABCDE-23456"),
      await sha256Hex("ABCDE-23456"),
    ]);
    assert.deepEqual(await recoveryCodeLookupHashes("ABCDE-23456", null), [
      await sha256Hex("ABCDE-23456"),
    ]);

    const { codes, statements } = await recoveryCodeStatements(harness.db, "u-rec", key);
    await harness.db.batch(statements);
    assert.equal(codes.length, 10);

    const stored = harness.sqlite
      .prepare("SELECT code_hash FROM recovery_codes WHERE user_id = 'u-rec'")
      .all() as { code_hash: string }[];
    assert.equal(stored.length, 10);
    assert.ok(stored.some((row) => row.code_hash === keyedHashes[0]) === false);
    const expectedFirst = await hmacSha256Hex(key, codes[0]);
    assert.ok(stored.some((row) => row.code_hash === expectedFirst));
  } finally {
    harness.close();
  }
});

test("turnstileSiteKey and passesTurnstile respect secret config and verify responses", async () => {
  assert.equal(turnstileSiteKey({ TURNSTILE_SITE_KEY: "0x4AAAAAAGafLgQTKbCWBH30" }), null);
  assert.equal(
    turnstileSiteKey({
      TURNSTILE_SECRET_KEY: "secret",
      TURNSTILE_SITE_KEY: "0x4AAAAAAGafLgQTKbCWBH30",
    }),
    "0x4AAAAAAGafLgQTKbCWBH30"
  );

  // Without secret, Turnstile is bypassed.
  assert.equal(await passesTurnstile(undefined, null, { secret: null }), true);

  // With secret, missing or non-string token fails without fetching.
  let called = false;
  const spyFetch = (async () => {
    called = true;
    return Response.json({ success: true });
  }) as unknown as typeof fetch;
  assert.equal(await passesTurnstile("", null, { secret: "sec", fetchFn: spyFetch }), false);
  assert.equal(await passesTurnstile(42, null, { secret: "sec", fetchFn: spyFetch }), false);
  assert.equal(called, false);

  // Valid token forwards secret, response, and remoteip.
  let receivedForm: FormData | null = null;
  const okFetch = (async (_url: string | URL | Request, init?: RequestInit) => {
    receivedForm = init?.body as FormData;
    return Response.json({ success: true });
  }) as unknown as typeof fetch;
  assert.equal(
    await passesTurnstile("tok-123", "198.51.100.7", { secret: "sec", fetchFn: okFetch }),
    true
  );
  assert.equal(receivedForm!.get("secret"), "sec");
  assert.equal(receivedForm!.get("response"), "tok-123");
  assert.equal(receivedForm!.get("remoteip"), "198.51.100.7");

  // Failed verification or network error returns false.
  const failFetch = (async () => Response.json({ success: false })) as unknown as typeof fetch;
  assert.equal(await passesTurnstile("tok-123", null, { secret: "sec", fetchFn: failFetch }), false);

  const throwingFetch = (async () => {
    throw new Error("network down");
  }) as unknown as typeof fetch;
  assert.equal(
    await passesTurnstile("tok-123", null, { secret: "sec", fetchFn: throwingFetch }),
    false
  );
});

test("sanitizedSettingsJson, requireUser, authLimited, visitorOf, and workerEnv helpers work together", async () => {
  assert.equal(sanitizedSettingsJson({ unknown: "x" }), null);
  assert.equal(sanitizedSettingsJson({ theme: "dark", unknown: "x" }), JSON.stringify({ theme: "dark" }));

  const noAddr = createTestContext({ throwClientAddress: true });
  assert.equal(visitorOf(noAddr.context), "unknown");

  const harness = createSqliteD1();
  try {
    seedUser(harness, "u-me");
    const { token, statements } = await sessionStatements(harness.db, "u-me", Date.now());
    await harness.db.batch(statements);

    // Missing DB -> 503.
    const noDbCtx = createTestContext({ url: "https://threadshot.app/api/me", method: "POST" });
    const noDbRes = await requireUser(noDbCtx.context, {});
    assert.ok(noDbRes instanceof Response);
    assert.equal(noDbRes.status, 503);

    // Cross-origin -> 403.
    const crossCtx = createTestContext({
      url: "https://threadshot.app/api/me",
      method: "POST",
      headers: { origin: "https://evil.example" },
    });
    const crossRes = await requireUser(crossCtx.context, { DB: harness.db });
    assert.ok(crossRes instanceof Response);
    assert.equal(crossRes.status, 403);

    // No cookie -> 401.
    const anonCtx = createTestContext({ url: "https://threadshot.app/api/me", method: "POST" });
    const anonRes = await requireUser(anonCtx.context, { DB: harness.db });
    assert.ok(anonRes instanceof Response);
    assert.equal(anonRes.status, 401);

    // Valid session -> returns { db, userId }.
    const authedCtx = createTestContext({
      url: "https://threadshot.app/api/me",
      method: "POST",
      cookies: { [HOST_SESSION_COOKIE]: token },
    });
    const authedRes = await requireUser(authedCtx.context, { DB: harness.db });
    assert.ok(!(authedRes instanceof Response));
    assert.equal(authedRes.userId, "u-me");

    // Rate limiting via AUTH_LIMIT binding and setEnvForTests.
    const seenKeys: string[] = [];
    const mockLimiter = {
      limit: async ({ key }: { key: string }) => {
        seenKeys.push(key);
        return { success: seenKeys.length === 1 };
      },
    } as unknown as RateLimit;

    setEnvForTests({ DB: harness.db, AUTH_LIMIT: mockLimiter });
    try {
      assert.equal(database(), harness.db);
      assert.equal(await authLimited(authedCtx.context), false);
      assert.equal(await authLimited(authedCtx.context), true);
      assert.equal(await limitVisitor("AUTH_LIMIT", authedCtx.context, "logout:custom"), 60);
      assert.deepEqual(seenKeys, ["203.0.113.10", "203.0.113.10", "logout:custom"]);
    } finally {
      setEnvForTests(null);
    }
  } finally {
    harness.close();
  }
});

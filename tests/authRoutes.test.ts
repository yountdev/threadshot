import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";

import { LAST_PASSKEY_MESSAGE } from "../src/lib/passkeyRemoval.ts";
import {
  HOST_SESSION_COOKIE,
  recoveryCodeHashes,
  SESSION_COOKIE,
  sha256Hex,
} from "../src/server/authCore.ts";
import {
  type AuthContext,
  type AuthCookies,
  type AuthHandlerDeps,
  handleDeletePasskey,
  handleLoginOptions,
  handleLoginVerify,
  handleLogout,
  handleRecover,
  handleRegenerateRecoveryCodes,
  handleRegisterOptions,
  handleRegisterVerify,
  handleRenamePasskey,
} from "../src/server/authHandlers.ts";

const MIGRATIONS = new URL("../migrations/", import.meta.url);
const NOW = Date.UTC(2026, 11, 20, 12, 0, 0);

const createSqlite = () => {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec("PRAGMA foreign_keys = ON");
  for (const file of readdirSync(MIGRATIONS).filter((name) => name.endsWith(".sql")).sort()) {
    sqlite.exec(readFileSync(new URL(file, MIGRATIONS), "utf8"));
  }
  return sqlite;
};

interface BoundStmt {
  sql: string;
  values: unknown[];
  first: <T = Record<string, unknown>>() => Promise<T | null>;
  all: <T = Record<string, unknown>>() => Promise<{ results: T[] }>;
  run: () => Promise<{ success: true; meta: { changes: number }; results: unknown[] }>;
}

const createD1 = (
  sqlite: DatabaseSync,
  hooks?: { beforeBatch?: (statements: BoundStmt[]) => void; failBatch?: boolean }
) => {
  const runStmt = (stmt: BoundStmt) => {
    const trimmed = stmt.sql.trim().toUpperCase();
    const returnsRows = trimmed.startsWith("SELECT") || trimmed.includes("RETURNING");
    const prepared = sqlite.prepare(stmt.sql);
    if (returnsRows) {
      const results = prepared.all(...(stmt.values as never[]));
      return { success: true as const, results, meta: { changes: results.length } };
    }
    const info = prepared.run(...(stmt.values as never[]));
    return { success: true as const, results: [] as unknown[], meta: { changes: Number(info.changes) } };
  };

  const makeBound = (sql: string, values: unknown[]): BoundStmt => ({
    sql,
    values,
    async first<T = Record<string, unknown>>() {
      const row = sqlite.prepare(sql).get(...(values as never[]));
      return (row as T | undefined) ?? null;
    },
    async all<T = Record<string, unknown>>() {
      return { results: sqlite.prepare(sql).all(...(values as never[])) as T[] };
    },
    async run() {
      return runStmt({ sql, values } as BoundStmt);
    },
  });

  return {
    prepare(sql: string) {
      return {
        bind: (...values: unknown[]) => makeBound(sql, values),
        ...makeBound(sql, []),
      };
    },
    async batch(statements: BoundStmt[]) {
      hooks?.beforeBatch?.(statements);
      if (hooks?.failBatch) {
        throw new Error("D1 batch failure");
      }
      sqlite.exec("BEGIN");
      try {
        const results = statements.map((stmt) => runStmt(stmt));
        sqlite.exec("COMMIT");
        return results;
      } catch (error) {
        sqlite.exec("ROLLBACK");
        throw error;
      }
    },
  } as unknown as D1Database;
};

const createCookieJar = (initial: Record<string, string> = {}) => {
  const values = new Map<string, string>(Object.entries(initial));
  const deleted: { name: string; options?: Record<string, unknown> }[] = [];
  const setCalls: { name: string; value: string; options?: Record<string, unknown> }[] = [];
  const cookies: AuthCookies = {
    get: (name) => (values.has(name) ? { value: values.get(name)! } : undefined),
    set: (name, value, options) => {
      values.set(name, value);
      setCalls.push({ name, value, options });
    },
    delete: (name, options) => {
      values.delete(name);
      deleted.push({ name, options });
    },
  };
  return { cookies, values, deleted, setCalls };
};

const makeContext = (
  path: string,
  options: {
    method?: string;
    origin?: string | null;
    body?: unknown;
    rawBody?: string;
    cookies?: Record<string, string>;
    params?: Record<string, string | undefined>;
    headers?: Record<string, string>;
    baseUrl?: string;
  } = {}
) => {
  const baseUrl = options.baseUrl ?? "https://threadshot.app";
  const url = new URL(path, baseUrl);
  const headers = new Headers(options.headers);
  if (options.origin !== null) {
    headers.set("origin", options.origin ?? url.origin);
  }
  if (options.body !== undefined || options.rawBody !== undefined) {
    headers.set("content-type", "application/json");
  }
  const request = new Request(url, {
    method: options.method ?? "POST",
    headers,
    body:
      options.rawBody !== undefined
        ? options.rawBody
        : options.body !== undefined
          ? JSON.stringify(options.body)
          : undefined,
  });
  const jar = createCookieJar(options.cookies);
  const context: AuthContext = {
    request,
    url,
    cookies: jar.cookies,
    params: options.params ?? {},
  };
  return { context, jar };
};

const makeDeps = (
  db: D1Database | null,
  overrides: Partial<AuthHandlerDeps> = {}
): AuthHandlerDeps => ({
  database: () => db,
  nowMs: () => NOW,
  recoveryCodeKey: () => null,
  limitAuth: async () => false,
  limitLogout: async () => false,
  limitAccount: async () => false,
  passesTurnstile: async () => true,
  ...overrides,
});

const seedSignedInUser = async (
  sqlite: DatabaseSync,
  userId: string,
  sessionToken = "session-token-main",
  passkeyIds = ["pk-1"]
) => {
  sqlite.prepare("INSERT INTO users (id, created_at) VALUES (?, ?)").run(userId, NOW - 10_000);
  sqlite
    .prepare("INSERT INTO sessions (id, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)")
    .run(await sha256Hex(sessionToken), userId, NOW - 10_000, NOW + 60_000);
  for (const [index, pkId] of passkeyIds.entries()) {
    sqlite
      .prepare(
        "INSERT INTO passkeys (id, user_id, public_key, counter, transports, backed_up, name, created_at) VALUES (?, ?, ?, ?, ?, 0, ?, ?)"
      )
      .run(pkId, userId, "AQID", index, JSON.stringify(["internal"]), `Key ${index + 1}`, NOW - 5_000);
  }
  return sessionToken;
};

// ---------------------------------------------------------------------------
// 1. /api/auth/register-options
// ---------------------------------------------------------------------------

test("register-options enforces same-origin, rate limit, DB availability, mode guards, and Turnstile", async () => {
  const sqlite = createSqlite();
  const db = createD1(sqlite);

  const cross = makeContext("/api/auth/register-options", { origin: "https://evil.example" });
  assert.equal((await handleRegisterOptions(cross.context, makeDeps(db))).status, 403);

  const limited = makeContext("/api/auth/register-options", { body: {} });
  assert.equal(
    (await handleRegisterOptions(limited.context, makeDeps(db, { limitAuth: async () => true }))).status,
    429
  );

  const noDb = makeContext("/api/auth/register-options", { body: {} });
  assert.equal((await handleRegisterOptions(noDb.context, makeDeps(null))).status, 503);

  const addSignedOut = makeContext("/api/auth/register-options", { body: { mode: "add" } });
  assert.equal((await handleRegisterOptions(addSignedOut.context, makeDeps(db))).status, 401);

  const badTurnstile = makeContext("/api/auth/register-options", { body: { turnstileToken: "bad" } });
  assert.equal(
    (await handleRegisterOptions(badTurnstile.context, makeDeps(db, { passesTurnstile: async () => false }))).status,
    400
  );

  const token = await seedSignedInUser(sqlite, "user-1", "tok-1", ["pk-existing"]);
  const regWhileSignedIn = makeContext("/api/auth/register-options", {
    body: { mode: "register" },
    cookies: { [HOST_SESSION_COOKIE]: token },
  });
  assert.equal((await handleRegisterOptions(regWhileSignedIn.context, makeDeps(db))).status, 409);
});

test("register-options creates register and add challenges and excludes existing passkeys", async () => {
  const sqlite = createSqlite();
  const db = createD1(sqlite);

  // New account registration
  const regReq = makeContext("/api/auth/register-options", { body: { mode: "register" } });
  const regRes = await handleRegisterOptions(regReq.context, makeDeps(db));
  assert.equal(regRes.status, 200);
  const regBody = (await regRes.json()) as {
    challengeId: string;
    options: { rp: { id: string }; challenge: string; excludeCredentials: unknown[] };
  };
  assert.equal(regBody.options.rp.id, "threadshot.app");
  assert.deepEqual(regBody.options.excludeCredentials, []);
  const regChallenge = sqlite
    .prepare("SELECT kind, challenge, user_id FROM auth_challenges WHERE id = ?")
    .get(regBody.challengeId) as { kind: string; challenge: string; user_id: string };
  assert.equal(regChallenge.kind, "register");
  assert.equal(regChallenge.challenge, regBody.options.challenge);
  assert.ok(regChallenge.user_id);

  // Adding a second passkey while signed in skips Turnstile and excludes existing credentials
  const token = await seedSignedInUser(sqlite, "user-2", "tok-2", ["pk-a"]);
  let turnstileCalled = false;
  const addReq = makeContext("/api/auth/register-options", {
    body: { mode: "add" },
    cookies: { [HOST_SESSION_COOKIE]: token },
  });
  const addRes = await handleRegisterOptions(
    addReq.context,
    makeDeps(db, {
      passesTurnstile: async () => {
        turnstileCalled = true;
        return false;
      },
    })
  );
  assert.equal(addRes.status, 200);
  assert.equal(turnstileCalled, false);
  const addBody = (await addRes.json()) as {
    challengeId: string;
    options: { excludeCredentials: { id: string; transports?: string[] }[] };
  };
  assert.deepEqual(addBody.options.excludeCredentials, [
    { id: "pk-a", transports: ["internal"], type: "public-key" },
  ]);
  const addChallenge = sqlite
    .prepare("SELECT kind, user_id FROM auth_challenges WHERE id = ?")
    .get(addBody.challengeId) as { kind: string; user_id: string };
  assert.deepEqual({ ...addChallenge }, { kind: "add", user_id: "user-2" });
});

// ---------------------------------------------------------------------------
// 2. /api/auth/register-verify
// ---------------------------------------------------------------------------

test("register-verify creates user, passkey, settings, recovery codes, and session; rejects replay and invalid responses", async () => {
  const sqlite = createSqlite();
  const db = createD1(sqlite);

  const optReq = makeContext("/api/auth/register-options", { body: { mode: "register" } });
  const optRes = await handleRegisterOptions(optReq.context, makeDeps(db));
  const { challengeId } = (await optRes.json()) as { challengeId: string };

  // Real @simplewebauthn/server rejects malformed response and consumes the challenge
  const badVerify = makeContext("/api/auth/register-verify", {
    body: { challengeId, response: { invalid: true } },
  });
  assert.equal((await handleRegisterVerify(badVerify.context, makeDeps(db))).status, 400);

  // Replaying the consumed challenge fails
  const replay = makeContext("/api/auth/register-verify", {
    body: { challengeId, response: {} },
  });
  assert.equal((await handleRegisterVerify(replay.context, makeDeps(db))).status, 400);

  // Fresh challenge with verified registration response
  const optReq2 = makeContext("/api/auth/register-options", { body: { mode: "register" } });
  const { challengeId: challengeId2 } = (await (await handleRegisterOptions(optReq2.context, makeDeps(db))).json()) as {
    challengeId: string;
  };
  const verifyReq = makeContext("/api/auth/register-verify", {
    body: {
      challengeId: challengeId2,
      response: { id: "cred-new" },
      historyEnabled: false,
      settings: { theme: "dark", unknownKey: "ignored" },
    },
    headers: { "user-agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X)" },
  });
  const verifyRes = await handleRegisterVerify(
    verifyReq.context,
    makeDeps(db, {
      verifyRegistration: async () =>
        ({
          verified: true,
          registrationInfo: {
            credential: {
              id: "cred-new",
              publicKey: new Uint8Array([1, 2, 3, 4]),
              counter: 7,
              transports: ["internal"],
            },
            credentialBackedUp: true,
          },
        }) as Awaited<ReturnType<NonNullable<AuthHandlerDeps["verifyRegistration"]>>>,
    })
  );
  assert.equal(verifyRes.status, 200);
  const created = (await verifyRes.json()) as { created: boolean; recoveryCodes: string[] };
  assert.equal(created.created, true);
  assert.equal(created.recoveryCodes.length, 10);
  assert.ok(verifyReq.jar.values.get(HOST_SESSION_COOKIE));

  const user = sqlite.prepare("SELECT id, history_enabled, thumbnails_enabled FROM users").get() as {
    id: string;
    history_enabled: number;
    thumbnails_enabled: number;
  };
  assert.equal(user.history_enabled, 0);
  assert.equal(user.thumbnails_enabled, 0);

  const passkey = sqlite.prepare("SELECT id, name, backed_up, counter FROM passkeys WHERE user_id = ?").get(user.id) as {
    id: string;
    name: string;
    backed_up: number;
    counter: number;
  };
  assert.deepEqual({ ...passkey }, { id: "cred-new", name: "Mac", backed_up: 1, counter: 7 });

  const settings = sqlite.prepare("SELECT settings FROM user_settings WHERE user_id = ?").get(user.id) as {
    settings: string;
  };
  assert.deepEqual(JSON.parse(settings.settings), { theme: "dark" });

  const codeCount = sqlite.prepare("SELECT COUNT(*) AS n FROM recovery_codes WHERE user_id = ?").get(user.id) as {
    n: number;
  };
  assert.equal(codeCount.n, 10);
});

test("register-verify add mode requires matching signed-in user and appends passkey", async () => {
  const sqlite = createSqlite();
  const db = createD1(sqlite);
  const token = await seedSignedInUser(sqlite, "user-add", "tok-add", ["pk-1"]);

  // Wrong user / signed out rejected with 401
  sqlite
    .prepare("INSERT INTO auth_challenges (id, challenge, kind, user_id, expires_at) VALUES (?, ?, 'add', ?, ?)")
    .run("ch-unauth", "chal", "user-add", NOW + 60_000);
  const unauthReq = makeContext("/api/auth/register-verify", { body: { challengeId: "ch-unauth", response: {} } });
  assert.equal((await handleRegisterVerify(unauthReq.context, makeDeps(db))).status, 401);

  // Valid signed-in user adds second passkey
  sqlite
    .prepare("INSERT INTO auth_challenges (id, challenge, kind, user_id, expires_at) VALUES (?, ?, 'add', ?, ?)")
    .run("ch-ok", "chal2", "user-add", NOW + 60_000);
  const addReq = makeContext("/api/auth/register-verify", {
    body: { challengeId: "ch-ok", response: { id: "pk-2" } },
    cookies: { [HOST_SESSION_COOKIE]: token },
    headers: { "user-agent": "Mozilla/5.0 (iPhone; CPU iPhone OS 26_0)" },
  });
  const addRes = await handleRegisterVerify(
    addReq.context,
    makeDeps(db, {
      verifyRegistration: async () =>
        ({
          verified: true,
          registrationInfo: {
            credential: {
              id: "pk-2",
              publicKey: new Uint8Array([9, 8, 7]),
              counter: 0,
              transports: ["usb"],
            },
            credentialBackedUp: false,
          },
        }) as Awaited<ReturnType<NonNullable<AuthHandlerDeps["verifyRegistration"]>>>,
    })
  );
  assert.equal(addRes.status, 200);
  assert.deepEqual(await addRes.json(), { added: true });
  const added = sqlite.prepare("SELECT name FROM passkeys WHERE id = 'pk-2'").get() as { name: string };
  assert.equal(added.name, "Security key");
});

// ---------------------------------------------------------------------------
// 3. /api/auth/login-options & 4. /api/auth/login-verify
// ---------------------------------------------------------------------------

test("login-options and login-verify authenticate a passkey, update counter/last_used_at, and set session cookie", async () => {
  const sqlite = createSqlite();
  const db = createD1(sqlite);
  await seedSignedInUser(sqlite, "user-login", "old-tok", ["pk-login"]);

  // Guards on login-options
  const cross = makeContext("/api/auth/login-options", { origin: "https://other.example" });
  assert.equal((await handleLoginOptions(cross.context, makeDeps(db))).status, 403);
  assert.equal(
    (await handleLoginOptions(makeContext("/api/auth/login-options").context, makeDeps(db, { limitAuth: async () => true }))).status,
    429
  );
  assert.equal((await handleLoginOptions(makeContext("/api/auth/login-options").context, makeDeps(null))).status, 503);

  // Issue login challenge
  const optRes = await handleLoginOptions(makeContext("/api/auth/login-options").context, makeDeps(db));
  assert.equal(optRes.status, 200);
  const { challengeId, options } = (await optRes.json()) as { challengeId: string; options: { rpId: string } };
  assert.equal(options.rpId, "threadshot.app");

  // Unknown passkey rejected
  const unknownReq = makeContext("/api/auth/login-verify", {
    body: { challengeId, response: { id: "does-not-exist" } },
  });
  assert.equal((await handleLoginVerify(unknownReq.context, makeDeps(db))).status, 400);

  // Real @simplewebauthn/server rejects invalid assertion
  const optRes2 = await handleLoginOptions(makeContext("/api/auth/login-options").context, makeDeps(db));
  const { challengeId: cid2 } = (await optRes2.json()) as { challengeId: string };
  const badSig = makeContext("/api/auth/login-verify", {
    body: { challengeId: cid2, response: { id: "pk-login", response: {} } },
  });
  assert.equal((await handleLoginVerify(badSig.context, makeDeps(db))).status, 400);

  // Valid login on HTTP localhost uses plain SESSION_COOKIE
  const optRes3 = await handleLoginOptions(
    makeContext("/api/auth/login-options", { baseUrl: "http://localhost:4321" }).context,
    makeDeps(db)
  );
  const { challengeId: cid3 } = (await optRes3.json()) as { challengeId: string };
  const loginReq = makeContext("/api/auth/login-verify", {
    baseUrl: "http://localhost:4321",
    body: { challengeId: cid3, response: { id: "pk-login" } },
  });
  const loginRes = await handleLoginVerify(
    loginReq.context,
    makeDeps(db, {
      verifyAuthentication: async () =>
        ({
          verified: true,
          authenticationInfo: { newCounter: 42 },
        }) as Awaited<ReturnType<NonNullable<AuthHandlerDeps["verifyAuthentication"]>>>,
    })
  );
  assert.equal(loginRes.status, 200);
  assert.deepEqual(await loginRes.json(), { signedIn: true });
  assert.ok(loginReq.jar.values.get(SESSION_COOKIE));

  const updated = sqlite.prepare("SELECT counter, last_used_at FROM passkeys WHERE id = 'pk-login'").get() as {
    counter: number;
    last_used_at: number;
  };
  assert.deepEqual({ ...updated }, { counter: 42, last_used_at: NOW });
});

// ---------------------------------------------------------------------------
// 5. /api/auth/logout
// ---------------------------------------------------------------------------

test("logout deletes the current session and clears cookies even if DB is unavailable", async () => {
  const sqlite = createSqlite();
  const db = createD1(sqlite);
  const token = await seedSignedInUser(sqlite, "user-out", "tok-out", ["pk-out"]);

  const cross = makeContext("/api/auth/logout", { origin: "https://evil.example" });
  assert.equal((await handleLogout(cross.context, makeDeps(db))).status, 403);
  assert.equal(
    (await handleLogout(makeContext("/api/auth/logout").context, makeDeps(db, { limitLogout: async () => true }))).status,
    429
  );

  const req = makeContext("/api/auth/logout", { cookies: { [HOST_SESSION_COOKIE]: token } });
  const res = await handleLogout(req.context, makeDeps(db));
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { signedOut: true });
  assert.equal(req.jar.values.has(HOST_SESSION_COOKIE), false);
  assert.deepEqual(
    req.jar.deleted.map((entry) => entry.name),
    [SESSION_COOKIE, HOST_SESSION_COOKIE]
  );
  const remaining = sqlite.prepare("SELECT COUNT(*) AS n FROM sessions WHERE user_id = 'user-out'").get() as { n: number };
  assert.equal(remaining.n, 0);

  // Still clears cookies when DB is null
  const noDbReq = makeContext("/api/auth/logout", { cookies: { [HOST_SESSION_COOKIE]: "stale" } });
  const noDbRes = await handleLogout(noDbReq.context, makeDeps(null));
  assert.equal(noDbRes.status, 200);
  assert.equal(noDbReq.jar.values.has(HOST_SESSION_COOKIE), false);
});

// ---------------------------------------------------------------------------
// 6. /api/auth/recover
// ---------------------------------------------------------------------------

test("recover signs in with a valid recovery code, revokes sessions & shortcut keys, and rolls back on batch error", async () => {
  const sqlite = createSqlite();
  const db = createD1(sqlite);
  await seedSignedInUser(sqlite, "user-rec", "old-session", ["pk-rec"]);
  sqlite
    .prepare("INSERT INTO shortcut_keys (key_hash, user_id, created_at) VALUES ('sk-hash', 'user-rec', ?)")
    .run(NOW - 5_000);

  // Store one HMAC-hashed code and one legacy SHA-256 code
  const key = "recovery-hmac-secret";
  const [hmacHash] = await recoveryCodeHashes("ABCDE-23456", key);
  const legacyHash = await sha256Hex("FGHJK-34567");
  sqlite.prepare("INSERT INTO recovery_codes (code_hash, user_id) VALUES (?, 'user-rec')").run(hmacHash);
  sqlite.prepare("INSERT INTO recovery_codes (code_hash, user_id) VALUES (?, 'user-rec')").run(legacyHash);

  const deps = makeDeps(db, { recoveryCodeKey: () => key });

  // Format check
  assert.equal(
    (await handleRecover(makeContext("/api/auth/recover", { body: { code: "not-a-code" } }).context, deps)).status,
    400
  );

  // Batch failure rolls back used_at so the code isn't burned
  const failingDb = createD1(sqlite, { failBatch: true });
  const failRes = await handleRecover(
    makeContext("/api/auth/recover", { body: { code: "abcde 23456" } }).context,
    makeDeps(failingDb, { recoveryCodeKey: () => key })
  );
  assert.equal(failRes.status, 503);
  const unburned = sqlite.prepare("SELECT used_at FROM recovery_codes WHERE code_hash = ?").get(hmacHash) as {
    used_at: number | null;
  };
  assert.equal(unburned.used_at, null);

  // Now the same code succeeds (normalized lowercase without dash)
  const okReq = makeContext("/api/auth/recover", { body: { code: "abcde23456" } });
  const okRes = await handleRecover(okReq.context, deps);
  assert.equal(okRes.status, 200);
  assert.deepEqual(await okRes.json(), { signedIn: true, recovered: true });
  const newToken = okReq.jar.values.get(HOST_SESSION_COOKIE);
  assert.ok(newToken);

  // Old session and shortcut keys are revoked; only the new session remains
  const sessions = sqlite.prepare("SELECT id FROM sessions WHERE user_id = 'user-rec'").all() as { id: string }[];
  assert.deepEqual(
    sessions.map((row) => row.id),
    [await sha256Hex(newToken!)]
  );
  const shortcutCount = sqlite.prepare("SELECT COUNT(*) AS n FROM shortcut_keys WHERE user_id = 'user-rec'").get() as {
    n: number;
  };
  assert.equal(shortcutCount.n, 0);

  // Reusing the same code fails
  const reuseRes = await handleRecover(
    makeContext("/api/auth/recover", { body: { code: "ABCDE-23456" } }).context,
    deps
  );
  assert.equal(reuseRes.status, 400);

  // Legacy SHA-256 fallback code still works when RECOVERY_CODE_KEY is set
  const legacyRes = await handleRecover(
    makeContext("/api/auth/recover", { body: { code: "fghjk-34567" } }).context,
    deps
  );
  assert.equal(legacyRes.status, 200);
});

// ---------------------------------------------------------------------------
// 7. /api/me/recovery-codes
// ---------------------------------------------------------------------------

test("recovery-codes replaces all codes, revokes other sessions & shortcut keys, and keeps current session", async () => {
  const sqlite = createSqlite();
  const db = createD1(sqlite);
  const currentToken = await seedSignedInUser(sqlite, "user-rc", "tok-current", ["pk-rc"]);
  const otherHash = await sha256Hex("tok-other");
  sqlite
    .prepare("INSERT INTO sessions (id, user_id, created_at, expires_at) VALUES (?, 'user-rc', ?, ?)")
    .run(otherHash, NOW - 5_000, NOW + 60_000);
  sqlite
    .prepare("INSERT INTO shortcut_keys (key_hash, user_id, created_at) VALUES ('sk-rc', 'user-rc', ?)")
    .run(NOW - 5_000);
  sqlite
    .prepare("INSERT INTO recovery_codes (code_hash, user_id, used_at) VALUES ('old-hash', 'user-rc', ?)")
    .run(NOW - 1_000);

  // Unauthenticated rejected
  assert.equal((await handleRegenerateRecoveryCodes(makeContext("/api/me/recovery-codes").context, makeDeps(db))).status, 401);

  const req = makeContext("/api/me/recovery-codes", { cookies: { [HOST_SESSION_COOKIE]: currentToken } });
  const res = await handleRegenerateRecoveryCodes(req.context, makeDeps(db));
  assert.equal(res.status, 200);
  const { recoveryCodes } = (await res.json()) as { recoveryCodes: string[] };
  assert.equal(recoveryCodes.length, 10);

  const oldCode = sqlite.prepare("SELECT 1 FROM recovery_codes WHERE code_hash = 'old-hash'").get();
  assert.equal(oldCode, undefined);
  const newCount = sqlite.prepare("SELECT COUNT(*) AS n FROM recovery_codes WHERE user_id = 'user-rc'").get() as { n: number };
  assert.equal(newCount.n, 10);

  const sessions = sqlite.prepare("SELECT id FROM sessions WHERE user_id = 'user-rc'").all() as { id: string }[];
  assert.deepEqual(
    sessions.map((row) => row.id),
    [await sha256Hex(currentToken)]
  );
  const shortcuts = sqlite.prepare("SELECT COUNT(*) AS n FROM shortcut_keys WHERE user_id = 'user-rc'").get() as { n: number };
  assert.equal(shortcuts.n, 0);
});

// ---------------------------------------------------------------------------
// 8. /api/me/passkeys/[id] (PATCH & DELETE + concurrent deletion regression)
// ---------------------------------------------------------------------------

test("passkey PATCH renames a passkey and validates input", async () => {
  const sqlite = createSqlite();
  const db = createD1(sqlite);
  const token = await seedSignedInUser(sqlite, "user-pk", "tok-pk", ["pk-1"]);

  const blank = makeContext("/api/me/passkeys/pk-1", {
    method: "PATCH",
    params: { id: "pk-1" },
    body: { name: "   " },
    cookies: { [HOST_SESSION_COOKIE]: token },
  });
  assert.equal((await handleRenamePasskey(blank.context, makeDeps(db))).status, 400);

  const missing = makeContext("/api/me/passkeys/pk-missing", {
    method: "PATCH",
    params: { id: "pk-missing" },
    body: { name: "Laptop" },
    cookies: { [HOST_SESSION_COOKIE]: token },
  });
  assert.equal((await handleRenamePasskey(missing.context, makeDeps(db))).status, 404);

  const ok = makeContext("/api/me/passkeys/pk-1", {
    method: "PATCH",
    params: { id: "pk-1" },
    body: { name: "  Work   Laptop  " },
    cookies: { [HOST_SESSION_COOKIE]: token },
  });
  const res = await handleRenamePasskey(ok.context, makeDeps(db));
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { name: "Work Laptop" });
});

test("passkey DELETE removes a passkey when 2+ exist and revokes other sessions and shortcut keys", async () => {
  const sqlite = createSqlite();
  const db = createD1(sqlite);
  const token = await seedSignedInUser(sqlite, "user-del", "tok-del", ["pk-1", "pk-2"]);
  sqlite
    .prepare("INSERT INTO sessions (id, user_id, created_at, expires_at) VALUES (?, 'user-del', ?, ?)")
    .run(await sha256Hex("tok-other"), NOW - 5_000, NOW + 60_000);
  sqlite
    .prepare("INSERT INTO shortcut_keys (key_hash, user_id, created_at) VALUES ('sk-del', 'user-del', ?)")
    .run(NOW - 5_000);

  const req = makeContext("/api/me/passkeys/pk-2", {
    method: "DELETE",
    params: { id: "pk-2" },
    cookies: { [HOST_SESSION_COOKIE]: token },
  });
  const res = await handleDeletePasskey(req.context, makeDeps(db));
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { removed: true });

  const passkeys = sqlite.prepare("SELECT id FROM passkeys WHERE user_id = 'user-del'").all() as { id: string }[];
  assert.deepEqual(passkeys.map((row) => row.id), ["pk-1"]);

  const sessions = sqlite.prepare("SELECT id FROM sessions WHERE user_id = 'user-del'").all() as { id: string }[];
  assert.deepEqual(sessions.map((row) => row.id), [await sha256Hex(token)]);

  const shortcuts = sqlite.prepare("SELECT COUNT(*) AS n FROM shortcut_keys WHERE user_id = 'user-del'").get() as { n: number };
  assert.equal(shortcuts.n, 0);

  // Attempting to delete the last remaining passkey fails with 400
  const lastReq = makeContext("/api/me/passkeys/pk-1", {
    method: "DELETE",
    params: { id: "pk-1" },
    cookies: { [HOST_SESSION_COOKIE]: token },
  });
  const lastRes = await handleDeletePasskey(lastReq.context, makeDeps(db));
  assert.equal(lastRes.status, 400);
  assert.deepEqual(await lastRes.json(), { error: LAST_PASSKEY_MESSAGE });
});

test("concurrent passkey DELETE failing on last passkey does NOT revoke active sessions or shortcut keys", async () => {
  const sqlite = createSqlite();
  const token = await seedSignedInUser(sqlite, "user-race", "tok-race-cur", ["pk-a", "pk-b"]);
  const otherSessionHash = await sha256Hex("tok-race-other");
  sqlite
    .prepare("INSERT INTO sessions (id, user_id, created_at, expires_at) VALUES (?, 'user-race', ?, ?)")
    .run(otherSessionHash, NOW - 5_000, NOW + 60_000);
  sqlite
    .prepare("INSERT INTO shortcut_keys (key_hash, user_id, created_at) VALUES ('sk-race', 'user-race', ?)")
    .run(NOW - 5_000);

  // Simulate another concurrent request deleting pk-b right after the initial
  // counts check sees total=2 and before this request's batch executes.
  const racingDb = createD1(sqlite, {
    beforeBatch: () => {
      sqlite.prepare("DELETE FROM passkeys WHERE id = 'pk-b'").run();
    },
  });

  const req = makeContext("/api/me/passkeys/pk-a", {
    method: "DELETE",
    params: { id: "pk-a" },
    cookies: { [HOST_SESSION_COOKIE]: token },
  });
  const res = await handleDeletePasskey(req.context, makeDeps(racingDb));
  assert.equal(res.status, 400);
  assert.deepEqual(await res.json(), { error: LAST_PASSKEY_MESSAGE });

  // pk-a must remain, AND both active sessions and the shortcut key must remain intact!
  const passkeys = sqlite.prepare("SELECT id FROM passkeys WHERE user_id = 'user-race'").all() as { id: string }[];
  assert.deepEqual(passkeys.map((row) => row.id), ["pk-a"]);

  const sessions = sqlite.prepare("SELECT id FROM sessions WHERE user_id = 'user-race' ORDER BY id").all() as { id: string }[];
  assert.deepEqual(
    sessions.map((row) => row.id),
    [await sha256Hex(token), otherSessionHash].sort()
  );

  const shortcuts = sqlite.prepare("SELECT key_hash FROM shortcut_keys WHERE user_id = 'user-race'").all() as { key_hash: string }[];
  assert.deepEqual(shortcuts.map((row) => row.key_hash), ["sk-race"]);
});

test("concurrent passkey DELETE of the same key leaves unrelated sessions and shortcut keys intact", async () => {
  const sqlite = createSqlite();
  const token = await seedSignedInUser(sqlite, "user-race", "tok-race-cur", ["pk-a", "pk-b"]);
  const otherSessionHash = await sha256Hex("tok-race-other");
  sqlite
    .prepare("INSERT INTO sessions (id, user_id, created_at, expires_at) VALUES (?, 'user-race', ?, ?)")
    .run(otherSessionHash, NOW - 5_000, NOW + 60_000);
  sqlite
    .prepare("INSERT INTO shortcut_keys (key_hash, user_id, created_at) VALUES ('sk-race', 'user-race', ?)")
    .run(NOW - 5_000);

  const racingDb = createD1(sqlite, {
    beforeBatch: () => {
      sqlite.prepare("DELETE FROM passkeys WHERE id = 'pk-a'").run();
    },
  });

  const req = makeContext("/api/me/passkeys/pk-a", {
    method: "DELETE",
    params: { id: "pk-a" },
    cookies: { [HOST_SESSION_COOKIE]: token },
  });
  const res = await handleDeletePasskey(req.context, makeDeps(racingDb));
  assert.equal(res.status, 400);
  assert.deepEqual(await res.json(), { error: LAST_PASSKEY_MESSAGE });

  const passkeys = sqlite.prepare("SELECT id FROM passkeys WHERE user_id = 'user-race'").all() as { id: string }[];
  assert.deepEqual(passkeys.map((row) => row.id), ["pk-b"]);

  const sessions = sqlite.prepare("SELECT id FROM sessions WHERE user_id = 'user-race' ORDER BY id").all() as { id: string }[];
  assert.deepEqual(
    sessions.map((row) => row.id),
    [await sha256Hex(token), otherSessionHash].sort()
  );

  const shortcuts = sqlite.prepare("SELECT key_hash FROM shortcut_keys WHERE user_id = 'user-race'").all() as { key_hash: string }[];
  assert.deepEqual(shortcuts.map((row) => row.key_hash), ["sk-race"]);
});

test("register-options rejects malformed/non-object JSON (400) and oversized body (413) before creating a challenge, while allowing empty POST", async () => {
  const sqlite = createSqlite();
  const db = createD1(sqlite);
  const deps = makeDeps(db);
  const countChallenges = () =>
    (sqlite.prepare("SELECT COUNT(*) AS count FROM auth_challenges").get() as { count: number }).count;

  const malformed = makeContext("/api/auth/register-options", { rawBody: "{not valid json" });
  const malformedRes = await handleRegisterOptions(malformed.context, deps);
  assert.equal(malformedRes.status, 400);
  assert.equal(countChallenges(), 0);

  const nonObject = makeContext("/api/auth/register-options", { rawBody: "[1, 2, 3]" });
  const nonObjectRes = await handleRegisterOptions(nonObject.context, deps);
  assert.equal(nonObjectRes.status, 400);
  assert.equal(countChallenges(), 0);

  const oversized = makeContext("/api/auth/register-options", {
    rawBody: JSON.stringify({ pad: "a".repeat(70_000) }),
  });
  const oversizedRes = await handleRegisterOptions(oversized.context, deps);
  assert.equal(oversizedRes.status, 413);
  assert.equal(countChallenges(), 0);

  const empty = makeContext("/api/auth/register-options");
  const emptyRes = await handleRegisterOptions(empty.context, deps);
  assert.equal(emptyRes.status, 200);
  const data = (await emptyRes.json()) as { challengeId: string; options: { challenge: string } };
  assert.ok(data.challengeId);
  assert.ok(data.options.challenge);
  assert.equal(countChallenges(), 1);
});

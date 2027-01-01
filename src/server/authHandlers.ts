// Auth, recovery, and passkey route handlers with injected Worker bindings so
// automated tests can exercise every route against SQLite.

import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
} from "@simplewebauthn/server";
import { isoBase64URL } from "@simplewebauthn/server/helpers";

import { LAST_PASSKEY_MESSAGE, passkeyRemovalBlock } from "../lib/passkeyRemoval.ts";
import { DAY_MS, DAY_SECONDS } from "../lib/time.ts";
import {
  CHALLENGE_SECONDS,
  cleanPasskeyName,
  defaultPasskeyName,
  generateRecoveryCodes,
  HOST_SESSION_COOKIE,
  normalizeRecoveryCode,
  randomToken,
  recoveryCodeHashes,
  relyingParty,
  sanitizeSettings,
  SESSION_COOKIE,
  sessionCookieName,
  SESSION_DAYS,
  sha256Hex,
} from "./authCore.ts";
import { fail, json, readJson } from "./http.ts";
import { isSameOrigin, isSameOriginRequest } from "./sameOrigin.ts";

export interface AuthCookies {
  get(name: string): { value: string } | undefined;
  set(name: string, value: string, options?: Record<string, unknown>): void;
  delete(name: string, options?: Record<string, unknown>): void;
}

export interface AuthContext {
  request: Request;
  url: URL;
  cookies: AuthCookies;
  params: Record<string, string | undefined>;
}

export interface AuthHandlerDeps {
  database: () => D1Database | null;
  nowMs?: () => number;
  recoveryCodeKey?: () => string | null;
  limitAuth: (context: AuthContext) => Promise<boolean>;
  limitLogout: (context: AuthContext) => Promise<boolean>;
  limitAccount: (context: AuthContext, key: string) => Promise<boolean>;
  passesTurnstile: (token: unknown, ip: string | null) => Promise<boolean>;
  verifyRegistration?: typeof verifyRegistrationResponse;
  verifyAuthentication?: typeof verifyAuthenticationResponse;
}

type AuthResponse = Parameters<typeof verifyAuthenticationResponse>[0]["response"];

const unavailable = () => fail(503, "Accounts are unavailable right now. Try again later.");

const isAllowed = (context: AuthContext): boolean => {
  if (context.request.method !== "GET") {
    return isSameOriginRequest(context.request, context.url);
  }
  const site = context.request.headers.get("sec-fetch-site");
  if (site === "cross-site" || site === "same-site") {
    return false;
  }
  if (site === "same-origin" || isSameOrigin(context.request, context.url)) {
    return true;
  }
  const referer = context.request.headers.get("referer");
  if (!referer) {
    return false;
  }
  try {
    return new URL(referer).origin === context.url.origin;
  } catch {
    return false;
  }
};

const readSessionToken = (cookies: Pick<AuthCookies, "get">) =>
  cookies.get(HOST_SESSION_COOKIE)?.value ?? cookies.get(SESSION_COOKIE)?.value ?? null;

const clearSessionCookies = (cookies: Pick<AuthCookies, "delete">, url: URL) => {
  cookies.delete(SESSION_COOKIE, { path: "/" });
  if (url.protocol === "https:") {
    cookies.delete(HOST_SESSION_COOKIE, { path: "/", secure: true });
  }
};

const setSessionCookie = (context: AuthContext, token: string) => {
  const isHttps = context.url.protocol === "https:";
  context.cookies.set(sessionCookieName(context.url), token, {
    httpOnly: true,
    secure: isHttps,
    sameSite: "lax",
    path: "/",
    maxAge: SESSION_DAYS * DAY_SECONDS,
  });
  if (isHttps) {
    context.cookies.delete(SESSION_COOKIE, { path: "/" });
  }
};

const currentUserId = async (db: D1Database, cookies: Pick<AuthCookies, "get">, now: number) => {
  const token = readSessionToken(cookies);
  if (!token) {
    return null;
  }
  const row = await db
    .prepare("SELECT user_id FROM sessions WHERE id = ? AND expires_at > ?")
    .bind(await sha256Hex(token), now)
    .first<{ user_id: string }>();
  return row?.user_id ?? null;
};

const requireAuthUser = async (
  context: AuthContext,
  deps: AuthHandlerDeps
): Promise<{ db: D1Database; userId: string } | Response> => {
  if (!isAllowed(context)) {
    return fail(403, "Cross-site requests are not allowed.");
  }
  const db = deps.database();
  if (!db) {
    return unavailable();
  }
  const now = (deps.nowMs ?? Date.now)();
  try {
    const userId = await currentUserId(db, context.cookies, now);
    return userId ? { db, userId } : fail(401, "Sign in first.");
  } catch {
    return unavailable();
  }
};

const sessionStatements = async (db: D1Database, userId: string, now: number) => {
  const token = randomToken();
  return {
    token,
    statements: [
      db.prepare("DELETE FROM sessions WHERE user_id = ? AND expires_at < ?").bind(userId, now),
      db
        .prepare("INSERT INTO sessions (id, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)")
        .bind(await sha256Hex(token), userId, now, now + SESSION_DAYS * DAY_MS),
    ],
  };
};

const otherSessionsStatement = async (
  db: D1Database,
  cookies: Pick<AuthCookies, "get">,
  userId: string
) => {
  const token = readSessionToken(cookies);
  return db
    .prepare("DELETE FROM sessions WHERE user_id = ? AND id <> ?")
    .bind(userId, token ? await sha256Hex(token) : "");
};

const saveChallenge = async (
  db: D1Database,
  challenge: string,
  kind: "register" | "add" | "login",
  userId: string | null,
  now: number
) => {
  const id = randomToken(16);
  await db.batch([
    db.prepare("DELETE FROM auth_challenges WHERE expires_at < ?").bind(now),
    db
      .prepare(
        "INSERT INTO auth_challenges (id, challenge, kind, user_id, expires_at) VALUES (?, ?, ?, ?, ?)"
      )
      .bind(id, challenge, kind, userId, now + CHALLENGE_SECONDS * 1000),
  ]);
  return id;
};

const takeChallenge = async (db: D1Database, id: unknown, now: number) => {
  if (typeof id !== "string") {
    return null;
  }
  const row = await db
    .prepare(
      "DELETE FROM auth_challenges WHERE id = ? RETURNING challenge, kind, user_id, expires_at"
    )
    .bind(id)
    .first<{ challenge: string; kind: string; user_id: string | null; expires_at: number }>();
  return row && row.expires_at > now ? row : null;
};

const recoveryCodeStatements = async (db: D1Database, userId: string, key: string | null) => {
  const codes = generateRecoveryCodes();
  const hashes = await Promise.all(
    codes.map(async (code) => (await recoveryCodeHashes(code, key))[0])
  );
  return {
    codes,
    statements: [
      db.prepare("DELETE FROM recovery_codes WHERE user_id = ?").bind(userId),
      ...hashes.map((hash) =>
        db.prepare("INSERT INTO recovery_codes (code_hash, user_id) VALUES (?, ?)").bind(hash, userId)
      ),
    ],
  };
};

const sanitizedSettingsJson = (input: unknown) => {
  const clean = sanitizeSettings(input);
  return clean && Object.keys(clean).length > 0 ? JSON.stringify(clean) : null;
};

export const handleRegisterOptions = async (
  context: AuthContext,
  deps: AuthHandlerDeps
): Promise<Response> => {
  if (!isAllowed(context)) {
    return fail(403, "Cross-site requests are not allowed.");
  }
  if (await deps.limitAuth(context)) {
    return fail(429, "Too many attempts. Wait a minute and try again.");
  }
  const db = deps.database();
  if (!db) {
    return unavailable();
  }
  const now = (deps.nowMs ?? Date.now)();
  try {
    const body = await readJson(context.request);
    if (body instanceof Response) {
      return body;
    }
    const signedIn = await currentUserId(db, context.cookies, now);
    if (body.mode === "register" && signedIn) {
      return fail(409, "You're already signed in. Reload the page to see your account.");
    }
    if (body.mode === "add" && !signedIn) {
      return fail(401, "Sign in first.");
    }
    if (!signedIn) {
      const ip = context.request.headers.get("cf-connecting-ip");
      if (!(await deps.passesTurnstile(body.turnstileToken, ip))) {
        return fail(400, "Please complete the check and try again.");
      }
    }
    const userId = signedIn ?? randomToken(16);
    const existing = signedIn
      ? (
          await db
            .prepare("SELECT id, transports FROM passkeys WHERE user_id = ?")
            .bind(signedIn)
            .all<{ id: string; transports: string | null }>()
        ).results
      : [];
    const { rpID } = relyingParty(context.url);
    const options = await generateRegistrationOptions({
      rpName: "threadshot.app",
      rpID,
      userID: new TextEncoder().encode(userId),
      userName: `threadshot-${userId.slice(0, 6).toLowerCase()}`,
      userDisplayName: "Threadshot account",
      attestationType: "none",
      excludeCredentials: existing.map((row) => ({
        id: row.id,
        transports: row.transports ? JSON.parse(row.transports) : undefined,
      })),
      authenticatorSelection: { residentKey: "required", userVerification: "preferred" },
    });
    const challengeId = await saveChallenge(
      db,
      options.challenge,
      signedIn ? "add" : "register",
      userId,
      now
    );
    return json({ challengeId, options });
  } catch {
    return unavailable();
  }
};

export const handleRegisterVerify = async (
  context: AuthContext,
  deps: AuthHandlerDeps
): Promise<Response> => {
  if (!isAllowed(context)) {
    return fail(403, "Cross-site requests are not allowed.");
  }
  if (await deps.limitAuth(context)) {
    return fail(429, "Too many attempts. Wait a minute and try again.");
  }
  const db = deps.database();
  if (!db) {
    return unavailable();
  }
  const now = (deps.nowMs ?? Date.now)();
  const verify = deps.verifyRegistration ?? verifyRegistrationResponse;
  try {
    const body = await readJson(context.request);
    if (body instanceof Response) {
      return body;
    }
    const challenge = await takeChallenge(db, body.challengeId, now);
    if (!challenge || !challenge.user_id || challenge.kind === "login") {
      return fail(400, "That took too long. Please try again.");
    }
    const userId = challenge.user_id;
    if (challenge.kind === "add" && (await currentUserId(db, context.cookies, now)) !== userId) {
      return fail(401, "Sign in again to add a passkey.");
    }
    const { rpID, origin } = relyingParty(context.url);
    let verification;
    try {
      verification = await verify({
        response: body.response as Parameters<typeof verifyRegistrationResponse>[0]["response"],
        expectedChallenge: challenge.challenge,
        expectedOrigin: origin,
        expectedRPID: rpID,
        requireUserVerification: false,
      });
    } catch {
      return fail(400, "That passkey couldn't be checked. Please try again.");
    }
    if (!verification.verified || !verification.registrationInfo) {
      return fail(400, "That passkey couldn't be checked. Please try again.");
    }
    const { credential, credentialBackedUp } = verification.registrationInfo;
    const transports = credential.transports ?? [];
    const insertPasskey = db
      .prepare(
        "INSERT INTO passkeys (id, user_id, public_key, counter, transports, backed_up, name, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)"
      )
      .bind(
        credential.id,
        userId,
        isoBase64URL.fromBuffer(credential.publicKey),
        credential.counter,
        JSON.stringify(transports),
        credentialBackedUp ? 1 : 0,
        defaultPasskeyName(context.request.headers.get("user-agent") ?? "", transports),
        now
      );

    if (challenge.kind === "add") {
      await insertPasskey.run();
      return json({ added: true });
    }

    const statements = [
      db
        .prepare("INSERT INTO users (id, created_at, history_enabled, thumbnails_enabled) VALUES (?, ?, ?, ?)")
        .bind(userId, now, body.historyEnabled === false ? 0 : 1, body.historyEnabled === false ? 0 : 1),
      insertPasskey,
    ];
    const settings = sanitizedSettingsJson(body.settings);
    if (settings) {
      statements.push(
        db
          .prepare(
            "INSERT INTO user_settings (user_id, settings, version, updated_at) VALUES (?, ?, 1, ?)"
          )
          .bind(userId, settings, now)
      );
    }
    const recovery = await recoveryCodeStatements(db, userId, deps.recoveryCodeKey?.() ?? null);
    const session = await sessionStatements(db, userId, now);
    await db.batch([...statements, ...recovery.statements, ...session.statements]);
    setSessionCookie(context, session.token);
    return json({ created: true, recoveryCodes: recovery.codes });
  } catch {
    return unavailable();
  }
};

export const handleLoginOptions = async (
  context: AuthContext,
  deps: AuthHandlerDeps
): Promise<Response> => {
  if (!isAllowed(context)) {
    return fail(403, "Cross-site requests are not allowed.");
  }
  if (await deps.limitAuth(context)) {
    return fail(429, "Too many attempts. Wait a minute and try again.");
  }
  const db = deps.database();
  if (!db) {
    return unavailable();
  }
  const now = (deps.nowMs ?? Date.now)();
  try {
    const options = await generateAuthenticationOptions({
      rpID: relyingParty(context.url).rpID,
      userVerification: "preferred",
    });
    const challengeId = await saveChallenge(db, options.challenge, "login", null, now);
    return json({ challengeId, options });
  } catch {
    return unavailable();
  }
};

export const handleLoginVerify = async (
  context: AuthContext,
  deps: AuthHandlerDeps
): Promise<Response> => {
  if (!isAllowed(context)) {
    return fail(403, "Cross-site requests are not allowed.");
  }
  if (await deps.limitAuth(context)) {
    return fail(429, "Too many attempts. Wait a minute and try again.");
  }
  const db = deps.database();
  if (!db) {
    return unavailable();
  }
  const now = (deps.nowMs ?? Date.now)();
  const verify = deps.verifyAuthentication ?? verifyAuthenticationResponse;
  try {
    const body = await readJson(context.request);
    if (body instanceof Response) {
      return body;
    }
    const challenge = await takeChallenge(db, body.challengeId, now);
    if (!challenge || challenge.kind !== "login") {
      return fail(400, "That took too long. Please try again.");
    }
    const response = body.response as AuthResponse | undefined;
    const passkey =
      response && typeof response.id === "string"
        ? await db
            .prepare(
              "SELECT id, user_id, public_key, counter, transports FROM passkeys WHERE id = ?"
            )
            .bind(response.id)
            .first<{
              id: string;
              user_id: string;
              public_key: string;
              counter: number;
              transports: string | null;
            }>()
        : null;
    if (!response || !passkey) {
      return fail(400, "That passkey isn't linked to an account here.");
    }
    const { rpID, origin } = relyingParty(context.url);
    let verification;
    try {
      verification = await verify({
        response,
        expectedChallenge: challenge.challenge,
        expectedOrigin: origin,
        expectedRPID: rpID,
        requireUserVerification: false,
        credential: {
          id: passkey.id,
          publicKey: isoBase64URL.toBuffer(passkey.public_key),
          counter: passkey.counter,
          transports: passkey.transports ? JSON.parse(passkey.transports) : undefined,
        },
      });
    } catch {
      return fail(400, "That passkey couldn't be checked. Please try again.");
    }
    if (!verification.verified) {
      return fail(400, "That passkey couldn't be checked. Please try again.");
    }
    await db
      .prepare("UPDATE passkeys SET counter = ?, last_used_at = ? WHERE id = ?")
      .bind(verification.authenticationInfo.newCounter, now, passkey.id)
      .run();
    const session = await sessionStatements(db, passkey.user_id, now);
    await db.batch(session.statements);
    setSessionCookie(context, session.token);
    return json({ signedIn: true });
  } catch {
    return unavailable();
  }
};

export const handleLogout = async (
  context: AuthContext,
  deps: AuthHandlerDeps
): Promise<Response> => {
  if (!isAllowed(context)) {
    return fail(403, "Cross-site requests are not allowed.");
  }
  if (await deps.limitLogout(context)) {
    return fail(429, "Too many attempts. Wait a minute and try again.");
  }
  const db = deps.database();
  try {
    if (db) {
      const token = readSessionToken(context.cookies);
      if (token) {
        await db.prepare("DELETE FROM sessions WHERE id = ?").bind(await sha256Hex(token)).run();
      }
    }
  } catch {
    // The cookie is still cleared below.
  }
  clearSessionCookies(context.cookies, context.url);
  return json({ signedOut: true });
};

export const handleRecover = async (
  context: AuthContext,
  deps: AuthHandlerDeps
): Promise<Response> => {
  if (!isAllowed(context)) {
    return fail(403, "Cross-site requests are not allowed.");
  }
  if (await deps.limitAuth(context)) {
    return fail(429, "Too many attempts. Wait a minute and try again.");
  }
  const db = deps.database();
  if (!db) {
    return unavailable();
  }
  const usedAt = (deps.nowMs ?? Date.now)();
  try {
    const body = await readJson(context.request);
    if (body instanceof Response) {
      return body;
    }
    const code = typeof body.code === "string" ? normalizeRecoveryCode(body.code) : null;
    if (!code) {
      return fail(400, "That isn't a recovery code. They look like ABCDE-23456.");
    }
    let row: { user_id: string } | null = null;
    let codeHash = "";
    for (const hash of await recoveryCodeHashes(code, deps.recoveryCodeKey?.() ?? null)) {
      codeHash = hash;
      row = await db
        .prepare(
          "UPDATE recovery_codes SET used_at = ? WHERE code_hash = ? AND used_at IS NULL RETURNING user_id"
        )
        .bind(usedAt, hash)
        .first<{ user_id: string }>();
      if (row) {
        break;
      }
    }
    if (!row) {
      return fail(400, "That code is wrong or has already been used.");
    }
    const { token, statements } = await sessionStatements(db, row.user_id, usedAt);
    try {
      await db.batch([
        db.prepare("DELETE FROM sessions WHERE user_id = ?").bind(row.user_id),
        db.prepare("DELETE FROM shortcut_keys WHERE user_id = ?").bind(row.user_id),
        ...statements,
      ]);
    } catch (error) {
      await db
        .prepare("UPDATE recovery_codes SET used_at = NULL WHERE code_hash = ? AND used_at = ?")
        .bind(codeHash, usedAt)
        .run()
        .catch(() => {});
      throw error;
    }
    setSessionCookie(context, token);
    return json({ signedIn: true, recovered: true });
  } catch {
    return unavailable();
  }
};

export const handleRegenerateRecoveryCodes = async (
  context: AuthContext,
  deps: AuthHandlerDeps
): Promise<Response> => {
  const auth = await requireAuthUser(context, deps);
  if (auth instanceof Response) {
    return auth;
  }
  if (await deps.limitAccount(context, `recovery:${auth.userId}`)) {
    return fail(429, "Too many changes at once. Try again in a minute.");
  }
  try {
    const { codes, statements } = await recoveryCodeStatements(
      auth.db,
      auth.userId,
      deps.recoveryCodeKey?.() ?? null
    );
    await auth.db.batch([
      ...statements,
      await otherSessionsStatement(auth.db, context.cookies, auth.userId),
      auth.db.prepare("DELETE FROM shortcut_keys WHERE user_id = ?").bind(auth.userId),
    ]);
    return json({ recoveryCodes: codes });
  } catch {
    return unavailable();
  }
};

export const handleRenamePasskey = async (
  context: AuthContext,
  deps: AuthHandlerDeps
): Promise<Response> => {
  const auth = await requireAuthUser(context, deps);
  if (auth instanceof Response) {
    return auth;
  }
  if (await deps.limitAccount(context, `passkey:${auth.userId}`)) {
    return fail(429, "Too many changes at once. Try again in a minute.");
  }
  const body = await readJson(context.request);
  if (body instanceof Response) {
    return body;
  }
  const name = cleanPasskeyName(body.name);
  if (!name) {
    return fail(400, "Give the passkey a name.");
  }
  try {
    const result = await auth.db
      .prepare("UPDATE passkeys SET name = ? WHERE id = ? AND user_id = ?")
      .bind(name, context.params.id, auth.userId)
      .run();
    return result.meta.changes ? json({ name }) : fail(404, "That passkey isn't on your account.");
  } catch {
    return unavailable();
  }
};

export const handleDeletePasskey = async (
  context: AuthContext,
  deps: AuthHandlerDeps
): Promise<Response> => {
  const auth = await requireAuthUser(context, deps);
  if (auth instanceof Response) {
    return auth;
  }
  if (await deps.limitAccount(context, `passkey:${auth.userId}`)) {
    return fail(429, "Too many changes at once. Try again in a minute.");
  }
  try {
    const passkeyId = context.params.id ?? null;
    const counts = await auth.db
      .prepare("SELECT COUNT(*) AS total, SUM(id = ?) AS mine FROM passkeys WHERE user_id = ?")
      .bind(passkeyId, auth.userId)
      .first<{ total: number; mine: number | null }>();
    if (!counts?.mine) {
      return fail(404, "That passkey isn't on your account.");
    }
    const block = passkeyRemovalBlock(counts.total);
    if (block) {
      return fail(400, block);
    }
    const token = readSessionToken(context.cookies);
    const currentSessionHash = token ? await sha256Hex(token) : "";
    // Guard session and shortcut-key revocation with the same predicate as the
    // passkey delete so a concurrent delete that fails with 0 changes never
    // revokes active sessions or shortcut keys.
    const [, , result] = await auth.db.batch([
      auth.db
        .prepare(
          `DELETE FROM sessions WHERE user_id = ? AND id <> ?
           AND EXISTS (SELECT 1 FROM passkeys WHERE id = ? AND user_id = ?)
           AND (SELECT COUNT(*) FROM passkeys WHERE user_id = ?) > 1`
        )
        .bind(auth.userId, currentSessionHash, passkeyId, auth.userId, auth.userId),
      auth.db
        .prepare(
          `DELETE FROM shortcut_keys WHERE user_id = ?
           AND EXISTS (SELECT 1 FROM passkeys WHERE id = ? AND user_id = ?)
           AND (SELECT COUNT(*) FROM passkeys WHERE user_id = ?) > 1`
        )
        .bind(auth.userId, passkeyId, auth.userId, auth.userId),
      auth.db
        .prepare(
          `DELETE FROM passkeys WHERE id = ? AND user_id = ?
           AND (SELECT COUNT(*) FROM passkeys WHERE user_id = ?) > 1`
        )
        .bind(passkeyId, auth.userId, auth.userId),
    ]);
    if (!result.meta.changes) {
      return fail(400, LAST_PASSKEY_MESSAGE);
    }
    return json({ removed: true });
  } catch {
    return unavailable();
  }
};

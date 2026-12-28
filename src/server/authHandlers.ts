import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
} from "@simplewebauthn/server";
import { isoBase64URL } from "@simplewebauthn/server/helpers";

import {
  clearSessionCookies,
  currentUserId,
  endSession,
  isAllowedRequest,
  nowMs,
  recoveryCodeLookupHashes,
  recoveryCodeStatements,
  sanitizedSettingsJson,
  sessionStatements,
  setSessionCookie,
  startSession,
  takeChallenge,
  unavailable,
  saveChallenge,
  type AuthContext,
} from "./accounts.ts";
import { defaultPasskeyName, randomToken, relyingParty, normalizeRecoveryCode } from "./authCore.ts";
import { bearerToken, DEV_TEST_USER_ID, devLoginAllowed } from "./devLoginCore.ts";
import { fail, json, readJson } from "./http.ts";

export type { AuthContext };

const errorMessages = (error: unknown): string => {
  if (!(error instanceof Error)) {
    return String(error ?? "");
  }
  const cause = "cause" in error && error.cause ? ` ${errorMessages(error.cause)}` : "";
  return `${error.message}${cause}`;
};

const isDuplicatePasskeyError = (error: unknown): boolean =>
  /(?:UNIQUE|PRIMARY KEY) constraint failed:\s*passkeys\.id\b/i.test(errorMessages(error));

export interface RegisterOptionsDeps {
  db: D1Database | null;
  isRateLimited: () => Promise<boolean>;
  passesTurnstile: (token: unknown, ip: string | null) => Promise<boolean>;
  generateRegistrationOptions?: typeof generateRegistrationOptions;
  now?: () => number;
  randomToken?: (byteCount?: number) => string;
}

export const handleRegisterOptions = async (
  context: AuthContext,
  deps: RegisterOptionsDeps
): Promise<Response> => {
  if (!isAllowedRequest(context)) {
    return fail(403, "Cross-site requests are not allowed.");
  }
  if (await deps.isRateLimited()) {
    return fail(429, "Too many attempts. Wait a minute and try again.");
  }
  const { db } = deps;
  if (!db) {
    return unavailable();
  }
  const now = deps.now ?? nowMs;
  const makeToken = deps.randomToken ?? randomToken;
  const createOptions = deps.generateRegistrationOptions ?? generateRegistrationOptions;
  try {
    const body = await readJson(context.request);
    const signedIn = await currentUserId(db, context, now());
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
    const userId = signedIn ?? makeToken(16);
    const existing = signedIn
      ? (
          await db
            .prepare("SELECT id, transports FROM passkeys WHERE user_id = ?")
            .bind(signedIn)
            .all<{ id: string; transports: string | null }>()
        ).results
      : [];
    const { rpID } = relyingParty(context.url);
    const options = await createOptions({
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
      now()
    );
    return json({ challengeId, options });
  } catch {
    return unavailable();
  }
};

export interface RegisterVerifyDeps {
  db: D1Database | null;
  isRateLimited: () => Promise<boolean>;
  recoveryCodeKey?: string | null;
  verifyRegistrationResponse?: typeof verifyRegistrationResponse;
  now?: () => number;
}

export const handleRegisterVerify = async (
  context: AuthContext,
  deps: RegisterVerifyDeps
): Promise<Response> => {
  if (!isAllowedRequest(context)) {
    return fail(403, "Cross-site requests are not allowed.");
  }
  if (await deps.isRateLimited()) {
    return fail(429, "Too many attempts. Wait a minute and try again.");
  }
  const { db } = deps;
  if (!db) {
    return unavailable();
  }
  const now = deps.now ?? nowMs;
  const verifyRegistration = deps.verifyRegistrationResponse ?? verifyRegistrationResponse;
  try {
    const body = await readJson(context.request);
    const challenge = await takeChallenge(db, body.challengeId, now());
    if (!challenge || !challenge.user_id || challenge.kind === "login") {
      return fail(400, "That took too long. Please try again.");
    }
    const userId = challenge.user_id;
    const signedIn = await currentUserId(db, context, now());
    if (challenge.kind === "add" && signedIn !== userId) {
      return fail(401, "Sign in again to add a passkey.");
    }
    if (challenge.kind === "register" && signedIn) {
      return fail(409, "You're already signed in. Reload the page to see your account.");
    }
    const { rpID, origin } = relyingParty(context.url);
    let verification;
    try {
      verification = await verifyRegistration({
        // The browser's reply is checked field by field by the library.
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
    const timestamp = now();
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
        timestamp
      );

    if (challenge.kind === "add") {
      try {
        await insertPasskey.run();
      } catch (error) {
        if (isDuplicatePasskeyError(error)) {
          return fail(409, "That passkey is already registered.");
        }
        throw error;
      }
      return json({ added: true });
    }

    const statements = [
      db
        // Thumbnails come on with history; either can be turned off later.
        .prepare("INSERT INTO users (id, created_at, history_enabled, thumbnails_enabled) VALUES (?, ?, ?, ?)")
        .bind(
          userId,
          timestamp,
          body.historyEnabled === false ? 0 : 1,
          body.historyEnabled === false ? 0 : 1
        ),
      insertPasskey,
    ];
    // This browser's saved defaults become the new account's.
    const settings = sanitizedSettingsJson(body.settings);
    if (settings) {
      statements.push(
        db
          .prepare(
            "INSERT INTO user_settings (user_id, settings, version, updated_at) VALUES (?, ?, 1, ?)"
          )
          .bind(userId, settings, timestamp)
      );
    }
    const recovery = await recoveryCodeStatements(db, userId, deps.recoveryCodeKey);
    const session = await sessionStatements(db, userId, timestamp);
    // One batch, so a failure never leaves an account without codes or a session.
    try {
      await db.batch([...statements, ...recovery.statements, ...session.statements]);
    } catch (error) {
      if (isDuplicatePasskeyError(error)) {
        return fail(409, "That passkey is already registered.");
      }
      throw error;
    }
    setSessionCookie(context, session.token);
    return json({ created: true, recoveryCodes: recovery.codes });
  } catch {
    return unavailable();
  }
};

export interface LoginOptionsDeps {
  db: D1Database | null;
  isRateLimited: () => Promise<boolean>;
  generateAuthenticationOptions?: typeof generateAuthenticationOptions;
  now?: () => number;
}

export const handleLoginOptions = async (
  context: AuthContext,
  deps: LoginOptionsDeps
): Promise<Response> => {
  if (!isAllowedRequest(context)) {
    return fail(403, "Cross-site requests are not allowed.");
  }
  if (await deps.isRateLimited()) {
    return fail(429, "Too many attempts. Wait a minute and try again.");
  }
  const { db } = deps;
  if (!db) {
    return unavailable();
  }
  const now = deps.now ?? nowMs;
  const createOptions = deps.generateAuthenticationOptions ?? generateAuthenticationOptions;
  try {
    const options = await createOptions({
      rpID: relyingParty(context.url).rpID,
      userVerification: "preferred",
    });
    const challengeId = await saveChallenge(db, options.challenge, "login", null, now());
    return json({ challengeId, options });
  } catch {
    return unavailable();
  }
};

type AuthResponse = Parameters<typeof verifyAuthenticationResponse>[0]["response"];

export interface LoginVerifyDeps {
  db: D1Database | null;
  isRateLimited: () => Promise<boolean>;
  verifyAuthenticationResponse?: typeof verifyAuthenticationResponse;
  now?: () => number;
}

export const handleLoginVerify = async (
  context: AuthContext,
  deps: LoginVerifyDeps
): Promise<Response> => {
  if (!isAllowedRequest(context)) {
    return fail(403, "Cross-site requests are not allowed.");
  }
  if (await deps.isRateLimited()) {
    return fail(429, "Too many attempts. Wait a minute and try again.");
  }
  const { db } = deps;
  if (!db) {
    return unavailable();
  }
  const now = deps.now ?? nowMs;
  const verifyAuthentication = deps.verifyAuthenticationResponse ?? verifyAuthenticationResponse;
  try {
    const body = await readJson(context.request);
    const challenge = await takeChallenge(db, body.challengeId, now());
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
      verification = await verifyAuthentication({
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
    const timestamp = now();
    const session = await sessionStatements(db, passkey.user_id, timestamp);
    await db.batch([
      db
        .prepare("UPDATE passkeys SET counter = ?, last_used_at = ? WHERE id = ?")
        .bind(verification.authenticationInfo.newCounter, timestamp, passkey.id),
      ...session.statements,
    ]);
    setSessionCookie(context, session.token);
    return json({ signedIn: true });
  } catch {
    return unavailable();
  }
};

export interface RecoverDeps {
  db: D1Database | null;
  isRateLimited: () => Promise<boolean>;
  recoveryCodeKey?: string | null;
  now?: () => number;
}

export const handleRecover = async (
  context: AuthContext,
  deps: RecoverDeps
): Promise<Response> => {
  if (!isAllowedRequest(context)) {
    return fail(403, "Cross-site requests are not allowed.");
  }
  if (await deps.isRateLimited()) {
    return fail(429, "Too many attempts. Wait a minute and try again.");
  }
  const { db } = deps;
  if (!db) {
    return unavailable();
  }
  const now = deps.now ?? nowMs;
  try {
    const body = await readJson(context.request);
    const code = typeof body.code === "string" ? normalizeRecoveryCode(body.code) : null;
    if (!code) {
      return fail(400, "That isn't a recovery code. They look like ABCDE-23456.");
    }
    const usedAt = now();
    let row: { user_id: string } | null = null;
    let codeHash = "";
    for (const hash of await recoveryCodeLookupHashes(code, deps.recoveryCodeKey)) {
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
      // No session was made, so give the code back.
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

export interface LogoutDeps {
  db: D1Database | null;
  isRateLimited: () => Promise<boolean>;
}

export const handleLogout = async (
  context: AuthContext,
  deps: LogoutDeps
): Promise<Response> => {
  if (!isAllowedRequest(context)) {
    return fail(403, "Cross-site requests are not allowed.");
  }
  if (await deps.isRateLimited()) {
    return fail(429, "Too many attempts. Wait a minute and try again.");
  }
  const { db } = deps;
  try {
    if (db) {
      await endSession(db, context);
    }
  } catch {
    // The cookie is still cleared below.
  }
  clearSessionCookies(context.cookies, context.url);
  return json({ signedOut: true });
};

export interface DevLoginDeps {
  enabled: boolean;
  secret: unknown;
  db: D1Database | null;
  isRateLimited: () => Promise<boolean>;
  now?: () => number;
}

export const handleDevLogin = async (
  context: AuthContext,
  deps: DevLoginDeps
): Promise<Response> => {
  if (!deps.enabled) {
    return new Response(null, { status: 404 });
  }
  if (await deps.isRateLimited()) {
    return fail(429, "Too many attempts. Wait a minute and try again.");
  }
  const allowed = devLoginAllowed({
    secret: deps.secret,
    provided: bearerToken(context.request.headers.get("Authorization")),
    hostname: context.url.hostname,
  });
  if (!allowed) {
    return new Response(null, { status: 404 });
  }
  const { db } = deps;
  if (!db) {
    return unavailable();
  }
  const now = deps.now ?? nowMs;
  try {
    const timestamp = now();
    await db
      .prepare("INSERT OR IGNORE INTO users (id, created_at, history_enabled) VALUES (?, ?, 1)")
      .bind(DEV_TEST_USER_ID, timestamp)
      .run();
    await startSession(db, context, DEV_TEST_USER_ID, timestamp);
    return json({ signedIn: true, userId: DEV_TEST_USER_ID });
  } catch {
    return unavailable();
  }
};

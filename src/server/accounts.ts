import type { APIContext } from "astro";

import { DAY_MS, DAY_SECONDS } from "../lib/time.ts";
import {
  CHALLENGE_SECONDS,
  generateRecoveryCodes,
  HOST_SESSION_COOKIE,
  randomToken,
  recoveryCodeHashes,
  sanitizeSettings,
  SESSION_COOKIE,
  sessionCookieName,
  SESSION_DAYS,
  sha256Hex,
} from "./authCore.ts";
import { limitVisitor } from "./edge.ts";
import { fail } from "./http.ts";
import { isSameOrigin } from "./sameOrigin.ts";
import { getEnv, type WorkerEnv } from "./workerEnv.ts";

export interface AuthCookies {
  get: Pick<APIContext["cookies"], "get">["get"];
  has: Pick<APIContext["cookies"], "has">["has"];
  set: Pick<APIContext["cookies"], "set">["set"];
  delete: Pick<APIContext["cookies"], "delete">["delete"];
}

export interface AuthContext {
  request: Request;
  url: URL;
  cookies: AuthCookies;
  clientAddress?: string;
}

export const nowMs = () => Date.now();

// A version without the D1 binding, or D1 over its daily Free plan limit,
// turns accounts off; the editor keeps working without them.
export const unavailable = () =>
  fail(503, "Accounts are unavailable right now. Try again later.");

export const database = (envObj: WorkerEnv = getEnv()) =>
  (envObj.DB as D1Database | undefined) ?? null;

// Authenticated routes only accept same-origin requests, never sibling subdomains.
export const isAllowedRequest = (context: Pick<AuthContext, "request" | "url">): boolean => {
  if (context.request.method !== "GET") {
    return isSameOrigin(context.request, context.url);
  }
  const site = context.request.headers.get("sec-fetch-site");
  if (site === "cross-site" || site === "same-site") {
    return false;
  }
  if (site === "same-origin") {
    return true;
  }
  if (isSameOrigin(context.request, context.url)) {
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

export const authLimited = async (
  context: Pick<APIContext, "clientAddress">,
  envObj: WorkerEnv = getEnv()
) => (await limitVisitor("AUTH_LIMIT", context, undefined, envObj)) > 0;

export const readSessionToken = (cookies: Pick<AuthCookies, "get">) =>
  cookies.get(HOST_SESSION_COOKIE)?.value ?? cookies.get(SESSION_COOKIE)?.value ?? null;

export const hasSessionCookie = (cookies: Pick<AuthCookies, "has">) =>
  cookies.has(HOST_SESSION_COOKIE) || cookies.has(SESSION_COOKIE);

export const clearSessionCookies = (cookies: Pick<AuthCookies, "delete">, url: URL) => {
  cookies.delete(SESSION_COOKIE, { path: "/" });
  if (url.protocol === "https:") {
    cookies.delete(HOST_SESSION_COOKIE, { path: "/", secure: true });
  }
};

export const sessionStatements = async (db: D1Database, userId: string, now = nowMs()) => {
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

export const setSessionCookie = (context: Pick<AuthContext, "cookies" | "url">, token: string) => {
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

export const startSession = async (
  db: D1Database,
  context: Pick<AuthContext, "cookies" | "url">,
  userId: string,
  now = nowMs()
) => {
  const { token, statements } = await sessionStatements(db, userId, now);
  await db.batch(statements);
  setSessionCookie(context, token);
};

// Signs out the user's other browsers, keeping this request's session.
export const otherSessionsStatement = async (
  db: D1Database,
  context: Pick<AuthContext, "cookies">,
  userId: string
) => {
  const token = readSessionToken(context.cookies);
  return db
    .prepare("DELETE FROM sessions WHERE user_id = ? AND id <> ?")
    .bind(userId, token ? await sha256Hex(token) : "");
};

export const endSession = async (db: D1Database, context: Pick<AuthContext, "cookies" | "url">) => {
  const token = readSessionToken(context.cookies);
  if (token) {
    await db.prepare("DELETE FROM sessions WHERE id = ?").bind(await sha256Hex(token)).run();
  }
  clearSessionCookies(context.cookies, context.url);
};

// The signed-in user's id, or null.
export const currentUserId = async (
  db: D1Database,
  context: Pick<AuthContext, "cookies">,
  now = nowMs()
) => {
  const token = readSessionToken(context.cookies);
  if (!token) {
    return null;
  }
  const row = await db
    .prepare("SELECT user_id FROM sessions WHERE id = ? AND expires_at > ?")
    .bind(await sha256Hex(token), now)
    .first<{ user_id: string }>();
  return row?.user_id ?? null;
};

export const saveChallenge = async (
  db: D1Database,
  challenge: string,
  kind: "register" | "add" | "login",
  userId: string | null,
  now = nowMs()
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

// A challenge works once: it is deleted as it is read.
export const takeChallenge = async (db: D1Database, id: unknown, now = nowMs()) => {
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

// Lookup hashes for a recovery code: HMAC first when RECOVERY_CODE_KEY is set.
export const recoveryCodeLookupHashes = (
  code: string,
  key: string | null = getEnv().RECOVERY_CODE_KEY || null
) => recoveryCodeHashes(code, key);

// Replaces every recovery code the user has; returns the new ones, shown once.
export const recoveryCodeStatements = async (
  db: D1Database,
  userId: string,
  key: string | null = getEnv().RECOVERY_CODE_KEY || null
) => {
  const codes = generateRecoveryCodes();
  const hashes = await Promise.all(
    codes.map(async (code) => (await recoveryCodeLookupHashes(code, key))[0])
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

// Turnstile runs only when a secret is configured (TURNSTILE_SECRET_KEY), so
// without one the client isn't given a site key to wait on.
export const turnstileSiteKey = (envObj: WorkerEnv = getEnv()) =>
  envObj.TURNSTILE_SECRET_KEY ? ((envObj.TURNSTILE_SITE_KEY as string | undefined) ?? null) : null;

export const passesTurnstile = async (
  token: unknown,
  ip: string | null,
  options?: { secret?: string | null; fetchFn?: typeof fetch }
) => {
  const secret = options?.secret !== undefined ? options.secret : getEnv().TURNSTILE_SECRET_KEY;
  if (!secret) {
    return true;
  }
  if (typeof token !== "string" || !token) {
    return false;
  }
  const form = new FormData();
  form.append("secret", secret);
  form.append("response", token);
  if (ip) {
    form.append("remoteip", ip);
  }
  const fetchFn = options?.fetchFn ?? fetch;
  try {
    const res = await fetchFn("https://challenges.cloudflare.com/turnstile/v0/siteverify", {
      method: "POST",
      body: form,
      signal: AbortSignal.timeout(8000),
    });
    return ((await res.json()) as { success?: boolean }).success === true;
  } catch {
    return false;
  }
};

// Settings as stored: only known options, or null when there's nothing to keep.
export const sanitizedSettingsJson = (input: unknown) => {
  const clean = sanitizeSettings(input);
  return clean && Object.keys(clean).length > 0 ? JSON.stringify(clean) : null;
};

// For /api/me routes: the database and signed-in user, or the reply to send.
export const requireUser = async (
  context: Pick<AuthContext, "request" | "url" | "cookies">,
  envObj: WorkerEnv = getEnv()
): Promise<{ db: D1Database; userId: string } | Response> => {
  if (!isAllowedRequest(context)) {
    return fail(403, "Cross-site requests are not allowed.");
  }
  const db = database(envObj);
  if (!db) {
    return unavailable();
  }
  try {
    const userId = await currentUserId(db, context);
    return userId ? { db, userId } : fail(401, "Sign in first.");
  } catch {
    return unavailable();
  }
};

import type { APIContext } from "astro";
import { env } from "cloudflare:workers";

import {
  CHALLENGE_SECONDS,
  generateRecoveryCodes,
  randomToken,
  recoveryCodeHashes,
  sanitizeSettings,
  SESSION_COOKIE,
  SESSION_DAYS,
  sha256Hex,
} from "./authCore";
import { limitVisitor } from "./edge";
import { isSameOrigin } from "./sameOrigin";
import { isAllowedXClient } from "./xAccess";

const DAY_MS = 24 * 60 * 60 * 1000;

export const nowMs = () => Date.now();

export const json = (body: unknown, status = 200) =>
  Response.json(body, { status, headers: { "Cache-Control": "no-store" } });

export const fail = (status: number, error: string) => json({ error }, status);

// A version without the D1 binding, or D1 over its daily Free plan limit,
// turns accounts off; the editor keeps working without them.
export const unavailable = () =>
  fail(503, "Accounts are unavailable right now. Try again later.");

export const database = () => (env.DB as D1Database | undefined) ?? null;

export const readJson = async (request: Request): Promise<Record<string, unknown>> => {
  try {
    const body = await request.json();
    return body && typeof body === "object" ? (body as Record<string, unknown>) : {};
  } catch {
    return {};
  }
};

// Writes need the page's own Origin; reads accept any same-site browser fetch.
export const isAllowedRequest = (context: APIContext) =>
  context.request.method === "GET"
    ? isAllowedXClient(context.request, context.url)
    : isSameOrigin(context.request, context.url);

export const authLimited = async (context: APIContext) =>
  (await limitVisitor("AUTH_LIMIT", context)) > 0;

export const sessionStatements = async (db: D1Database, userId: string) => {
  const token = randomToken();
  const now = nowMs();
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

export const setSessionCookie = (context: APIContext, token: string) => {
  context.cookies.set(SESSION_COOKIE, token, {
    httpOnly: true,
    secure: context.url.protocol === "https:",
    sameSite: "lax",
    path: "/",
    maxAge: SESSION_DAYS * 24 * 60 * 60,
  });
};

export const startSession = async (db: D1Database, context: APIContext, userId: string) => {
  const { token, statements } = await sessionStatements(db, userId);
  await db.batch(statements);
  setSessionCookie(context, token);
};

// Signs out the user's other browsers, keeping this request's session.
export const otherSessionsStatement = async (
  db: D1Database,
  context: Pick<APIContext, "cookies">,
  userId: string
) => {
  const token = context.cookies.get(SESSION_COOKIE)?.value;
  return db
    .prepare("DELETE FROM sessions WHERE user_id = ? AND id <> ?")
    .bind(userId, token ? await sha256Hex(token) : "");
};

export const endSession = async (db: D1Database, context: APIContext) => {
  const token = context.cookies.get(SESSION_COOKIE)?.value;
  if (token) {
    await db.prepare("DELETE FROM sessions WHERE id = ?").bind(await sha256Hex(token)).run();
  }
  context.cookies.delete(SESSION_COOKIE, { path: "/" });
};

// The signed-in user's id, or null.
export const currentUserId = async (db: D1Database, context: Pick<APIContext, "cookies">) => {
  const token = context.cookies.get(SESSION_COOKIE)?.value;
  if (!token) {
    return null;
  }
  const row = await db
    .prepare("SELECT user_id FROM sessions WHERE id = ? AND expires_at > ?")
    .bind(await sha256Hex(token), nowMs())
    .first<{ user_id: string }>();
  return row?.user_id ?? null;
};

export const saveChallenge = async (
  db: D1Database,
  challenge: string,
  kind: "register" | "add" | "login",
  userId: string | null
) => {
  const id = randomToken(16);
  const now = nowMs();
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
export const takeChallenge = async (db: D1Database, id: unknown) => {
  if (typeof id !== "string") {
    return null;
  }
  const row = await db
    .prepare(
      "DELETE FROM auth_challenges WHERE id = ? RETURNING challenge, kind, user_id, expires_at"
    )
    .bind(id)
    .first<{ challenge: string; kind: string; user_id: string | null; expires_at: number }>();
  return row && row.expires_at > nowMs() ? row : null;
};

const recoveryCodeKey = () =>
  ((env as unknown as Record<string, unknown>).RECOVERY_CODE_KEY as string | undefined) || null;

// Lookup hashes for a recovery code: HMAC first when RECOVERY_CODE_KEY is set.
export const recoveryCodeLookupHashes = (code: string) =>
  recoveryCodeHashes(code, recoveryCodeKey());

// Replaces every recovery code the user has; returns the new ones, shown once.
export const recoveryCodeStatements = async (db: D1Database, userId: string) => {
  const codes = generateRecoveryCodes();
  const hashes = await Promise.all(
    codes.map(async (code) => (await recoveryCodeLookupHashes(code))[0])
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
export const turnstileSiteKey = () => {
  const vars = env as unknown as Record<string, unknown>;
  return vars.TURNSTILE_SECRET_KEY
    ? ((vars.TURNSTILE_SITE_KEY as string | undefined) ?? null)
    : null;
};

export const passesTurnstile = async (token: unknown, ip: string | null) => {
  const secret = (env as unknown as Record<string, unknown>).TURNSTILE_SECRET_KEY as
    | string
    | undefined;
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
  try {
    const res = await fetch("https://challenges.cloudflare.com/turnstile/v0/siteverify", {
      method: "POST",
      body: form,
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
  context: APIContext
): Promise<{ db: D1Database; userId: string } | Response> => {
  if (!isAllowedRequest(context)) {
    return fail(403, "Cross-site requests are not allowed.");
  }
  const db = database();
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

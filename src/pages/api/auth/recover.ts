import type { APIRoute } from "astro";

import {
  authLimited,
  database,
  isAllowedRequest,
  nowMs,
  recoveryCodeLookupHashes,
  sessionStatements,
  setSessionCookie,
  unavailable,
} from "../../../server/accounts.ts";
import { normalizeRecoveryCode } from "../../../server/authCore.ts";
import { fail, json, readJson } from "../../../server/http.ts";

// One recovery code signs in once, so its owner can add a new passkey. Every
// other session on the account ends.
export const POST: APIRoute = async (context) => {
  if (!isAllowedRequest(context)) {
    return fail(403, "Cross-site requests are not allowed.");
  }
  if (await authLimited(context)) {
    return fail(429, "Too many attempts. Wait a minute and try again.");
  }
  const db = database();
  if (!db) {
    return unavailable();
  }
  try {
    const body = await readJson(context.request);
    if (body instanceof Response) {
      return body;
    }
    const code = typeof body.code === "string" ? normalizeRecoveryCode(body.code) : null;
    if (!code) {
      return fail(400, "That isn't a recovery code. They look like ABCDE-23456.");
    }
    const usedAt = nowMs();
    let row: { user_id: string } | null = null;
    let codeHash = "";
    for (const hash of await recoveryCodeLookupHashes(code)) {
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
    const { token, statements } = await sessionStatements(db, row.user_id);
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

import type { APIRoute } from "astro";

import {
  authLimited,
  database,
  fail,
  isAllowedRequest,
  json,
  nowMs,
  readJson,
  startSession,
  unavailable,
} from "../../../server/accounts";
import { normalizeRecoveryCode, sha256Hex } from "../../../server/authCore";

// One recovery code signs in once, so its owner can add a new passkey.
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
    const code = typeof body.code === "string" ? normalizeRecoveryCode(body.code) : null;
    if (!code) {
      return fail(400, "That isn't a recovery code. They look like ABCDE-23456.");
    }
    const row = await db
      .prepare(
        "UPDATE recovery_codes SET used_at = ? WHERE code_hash = ? AND used_at IS NULL RETURNING user_id"
      )
      .bind(nowMs(), await sha256Hex(code))
      .first<{ user_id: string }>();
    if (!row) {
      return fail(400, "That code is wrong or has already been used.");
    }
    await startSession(db, context, row.user_id);
    return json({ signedIn: true, recovered: true });
  } catch {
    return unavailable();
  }
};

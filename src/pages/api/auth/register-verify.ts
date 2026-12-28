import { verifyRegistrationResponse } from "@simplewebauthn/server";
import { isoBase64URL } from "@simplewebauthn/server/helpers";
import type { APIRoute } from "astro";

import {
  authLimited,
  currentUserId,
  database,
  isAllowedRequest,
  nowMs,
  recoveryCodeStatements,
  sanitizedSettingsJson,
  sessionStatements,
  setSessionCookie,
  takeChallenge,
  unavailable,
} from "../../../server/accounts";
import { defaultPasskeyName, relyingParty } from "../../../server/authCore";
import { fail, json, readJson } from "../../../server/http";

// Checks the new passkey. A new account also gets its recovery codes, shown
// once in the reply, and starts signed in.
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
    const challenge = await takeChallenge(db, body.challengeId);
    if (!challenge || !challenge.user_id || challenge.kind === "login") {
      return fail(400, "That took too long. Please try again.");
    }
    const userId = challenge.user_id;
    if (challenge.kind === "add" && (await currentUserId(db, context)) !== userId) {
      return fail(401, "Sign in again to add a passkey.");
    }
    const { rpID, origin } = relyingParty(context.url);
    let verification;
    try {
      verification = await verifyRegistrationResponse({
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
    const now = nowMs();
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
        // Thumbnails come on with history; either can be turned off later.
        .prepare("INSERT INTO users (id, created_at, history_enabled, thumbnails_enabled) VALUES (?, ?, ?, ?)")
        .bind(userId, now, body.historyEnabled === false ? 0 : 1, body.historyEnabled === false ? 0 : 1),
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
          .bind(userId, settings, now)
      );
    }
    const recovery = await recoveryCodeStatements(db, userId);
    const session = await sessionStatements(db, userId);
    // One batch, so a failure never leaves an account without codes or a session.
    await db.batch([...statements, ...recovery.statements, ...session.statements]);
    setSessionCookie(context, session.token);
    return json({ created: true, recoveryCodes: recovery.codes });
  } catch {
    return unavailable();
  }
};

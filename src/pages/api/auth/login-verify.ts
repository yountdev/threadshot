import { verifyAuthenticationResponse } from "@simplewebauthn/server";
import { isoBase64URL } from "@simplewebauthn/server/helpers";
import type { APIRoute } from "astro";

import {
  authLimited,
  database,
  isAllowedRequest,
  nowMs,
  startSession,
  takeChallenge,
  unavailable,
} from "../../../server/accounts";
import { relyingParty } from "../../../server/authCore";
import { fail, json, readJson } from "../../../server/http";

type AuthResponse = Parameters<typeof verifyAuthenticationResponse>[0]["response"];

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
      verification = await verifyAuthenticationResponse({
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
      .bind(verification.authenticationInfo.newCounter, nowMs(), passkey.id)
      .run();
    await startSession(db, context, passkey.user_id);
    return json({ signedIn: true });
  } catch {
    return unavailable();
  }
};

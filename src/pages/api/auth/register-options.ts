import { generateRegistrationOptions } from "@simplewebauthn/server";
import type { APIRoute } from "astro";

import {
  authLimited,
  currentUserId,
  database,
  isAllowedRequest,
  passesTurnstile,
  saveChallenge,
  unavailable,
} from "../../../server/accounts.ts";
import { randomToken, relyingParty } from "../../../server/authCore.ts";
import { fail, json, readJson } from "../../../server/http.ts";

// Starts making a passkey: for a new account, or, when signed in, another
// passkey on the same account.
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
    const signedIn = await currentUserId(db, context);
    if (body.mode === "register" && signedIn) {
      return fail(409, "You're already signed in. Reload the page to see your account.");
    }
    if (body.mode === "add" && !signedIn) {
      return fail(401, "Sign in first.");
    }
    if (!signedIn) {
      const ip = context.request.headers.get("cf-connecting-ip");
      if (!(await passesTurnstile(body.turnstileToken, ip))) {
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
      userId
    );
    return json({ challengeId, options });
  } catch {
    return unavailable();
  }
};

import { generateAuthenticationOptions } from "@simplewebauthn/server";
import type { APIRoute } from "astro";

import {
  authLimited,
  database,
  isAllowedRequest,
  saveChallenge,
  unavailable,
} from "../../../server/accounts";
import { relyingParty } from "../../../server/authCore";
import { fail, json } from "../../../server/http";

// No username: the browser offers whichever passkeys it holds for this site.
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
    const options = await generateAuthenticationOptions({
      rpID: relyingParty(context.url).rpID,
      userVerification: "preferred",
    });
    const challengeId = await saveChallenge(db, options.challenge, "login", null);
    return json({ challengeId, options });
  } catch {
    return unavailable();
  }
};

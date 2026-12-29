import type { APIContext, APIRoute } from "astro";

import { requireUser } from "../../server/accounts";
import { limitVisitor, visitorOf } from "../../server/edge";
import { checkQuota, type QuotaDb, type QuotaResult } from "../../server/exportQuota";
import { createRateLimit } from "../../server/rateLimit";
import { countAnimated } from "../../server/stats";

// Animated exports are rendered in the browser and only for signed-in
// accounts; this hands out permission for one. This isolate-local limit backs
// up the rate-limit binding, which a Worker version can be missing.
const isLimited = createRateLimit({ limit: 2, windowMs: 60_000 });

const json = (body: QuotaResult, status = 200) =>
  Response.json(body, {
    status,
    headers: {
      "Cache-Control": "no-store",
      ...(body.available || body.reason === "signin" ? {} : { "Retry-After": String(body.retryAfter) }),
    },
  });

// Without its store the feature stays off rather than going unlimited.
const unavailable: QuotaResult = { available: false, reason: "site", retryAfter: 3600 };
const signIn: QuotaResult = { available: false, reason: "signin", retryAfter: 0 };

const quota = async (context: APIContext, db: QuotaDb, userId: string, spend: boolean) => {
  try {
    return await checkQuota(db, userId, { spend, visitor: visitorOf(context) });
  } catch {
    return unavailable;
  }
};

// The signed-in user and database, or the reply to send.
const userOf = async (context: APIContext) => {
  const auth = await requireUser(context);
  if (!(auth instanceof Response)) {
    return auth;
  }
  if (auth.status === 401) {
    return json(signIn, 401);
  }
  return auth.status === 403 ? auth : json(unavailable, 503);
};

// Whether an animated export is available now, without spending one.
export const GET: APIRoute = async (context) => {
  const auth = await userOf(context);
  if (auth instanceof Response) {
    return auth;
  }
  const result = await quota(context, auth.db, auth.userId, false);
  return json(result, result.available ? 200 : 429);
};

const spend = async (context: APIContext): Promise<QuotaResult | Response> => {
  const auth = await userOf(context);
  if (auth instanceof Response) {
    return auth;
  }
  const retryAfter =
    isLimited(auth.userId) ||
    (await limitVisitor("ANIMATED_EXPORT_LIMIT", context, auth.userId)) ||
    (await limitVisitor("ANIMATED_EXPORT_LIMIT", context));
  if (retryAfter) {
    return { available: false, reason: "account", retryAfter };
  }
  return quota(context, auth.db, auth.userId, true);
};

// Spends one of today's animated exports.
export const POST: APIRoute = async (context) => {
  const result = await spend(context);
  if (result instanceof Response) {
    if (result.status === 401) {
      countAnimated("signin");
    }
    return result;
  }
  countAnimated(result.available ? "granted" : result.reason);
  return json(result, result.available ? 200 : 429);
};

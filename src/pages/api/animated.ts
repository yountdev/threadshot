import type { APIContext, APIRoute } from "astro";

import { requireUser } from "../../server/accounts.ts";
import { limitVisitor, visitorOf } from "../../server/edge.ts";
import { checkQuota, type QuotaResult, type QuotaStore } from "../../server/exportQuota.ts";
import { createRateLimit } from "../../server/rateLimit.ts";
import { countAnimated } from "../../server/stats.ts";
import { workerEnv } from "../../server/workerEnv.ts";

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

const quota = async (context: APIContext, userId: string, spend: boolean) => {
  const store = workerEnv().LIMITS as QuotaStore | undefined;
  if (!store) {
    return unavailable;
  }
  try {
    return await checkQuota(store, userId, { spend, visitor: visitorOf(context) });
  } catch {
    return unavailable;
  }
};

// The signed-in user's id, or the reply to send.
const userOf = async (context: APIContext) => {
  const auth = await requireUser(context);
  if (!(auth instanceof Response)) {
    return auth.userId;
  }
  if (auth.status === 401) {
    return json(signIn, 401);
  }
  return auth.status === 403 ? auth : json(unavailable, 503);
};

// Whether an animated export is available now, without spending one.
export const GET: APIRoute = async (context) => {
  const userId = await userOf(context);
  if (userId instanceof Response) {
    return userId;
  }
  const result = await quota(context, userId, false);
  return json(result, result.available ? 200 : 429);
};

const spend = async (context: APIContext): Promise<QuotaResult | Response> => {
  const userId = await userOf(context);
  if (userId instanceof Response) {
    return userId;
  }
  const retryAfter =
    isLimited(userId) ||
    (await limitVisitor("ANIMATED_EXPORT_LIMIT", context, userId)) ||
    (await limitVisitor("ANIMATED_EXPORT_LIMIT", context));
  if (retryAfter) {
    return { available: false, reason: "account", retryAfter };
  }
  return quota(context, userId, true);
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

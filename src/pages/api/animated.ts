import type { APIContext, APIRoute } from "astro";

import { requireUser } from "../../server/accounts";
import { clientIpOf, limitVisitor } from "../../server/edge";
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

type Auth = Exclude<Awaited<ReturnType<typeof requireUser>>, Response>;

const quota = async (context: APIContext, auth: Auth, spend: boolean) => {
  try {
    return await checkQuota(auth.db as unknown as QuotaDb, auth.userId, {
      spend,
      visitor: clientIpOf(context),
    });
  } catch {
    return unavailable;
  }
};

// The signed-in user's auth context, or the reply to send.
const authOf = async (context: APIContext): Promise<Auth | Response> => {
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
  const auth = await authOf(context);
  if (auth instanceof Response) {
    return auth;
  }
  const result = await quota(context, auth, false);
  return json(result, result.available ? 200 : 429);
};

const spend = async (context: APIContext): Promise<QuotaResult | Response> => {
  const auth = await authOf(context);
  if (auth instanceof Response) {
    return auth;
  }
  const clientIp = clientIpOf(context);
  const retryAfter =
    isLimited(auth.userId) ||
    (await limitVisitor("ANIMATED_EXPORT_LIMIT", context, auth.userId)) ||
    (clientIp !== null ? await limitVisitor("ANIMATED_EXPORT_LIMIT", context, clientIp) : 0);
  if (retryAfter) {
    return { available: false, reason: "account", retryAfter };
  }
  return quota(context, auth, true);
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

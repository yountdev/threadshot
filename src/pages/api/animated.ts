import type { APIRoute } from "astro";
import { env } from "cloudflare:workers";

import { limitVisitor } from "../../server/edge";
import { checkQuota, type QuotaResult, type QuotaStore } from "../../server/exportQuota";
import { createRateLimit } from "../../server/rateLimit";
import { isAllowedXClient, visitorOf } from "../../server/xAccess";

// Animated exports are rendered in the browser; this only hands out permission
// for one. This isolate-local limit backs up the rate-limit binding, which a
// Worker version can be missing.
const isLimited = createRateLimit({ limit: 2, windowMs: 60_000 });

const json = (body: QuotaResult, status = 200) =>
  Response.json(body, {
    status,
    headers: {
      "Cache-Control": "no-store",
      ...(body.available ? {} : { "Retry-After": String(body.retryAfter) }),
    },
  });

// Without its store the feature stays off rather than going unlimited.
const unavailable: QuotaResult = { available: false, reason: "site", retryAfter: 3600 };

const quota = async (request: Request, address: () => string, spend: boolean) => {
  const store = env.LIMITS as QuotaStore | undefined;
  if (!store) {
    return unavailable;
  }
  try {
    return await checkQuota(store, visitorOf(request, address), { spend });
  } catch {
    return unavailable;
  }
};

// Whether an animated export is available now, without spending one.
export const GET: APIRoute = async (context) => {
  const { request, url } = context;
  if (!isAllowedXClient(request, url)) {
    return new Response("Cross-site requests are not allowed.", { status: 403 });
  }
  const result = await quota(request, () => context.clientAddress, false);
  return json(result, result.available ? 200 : 429);
};

// Spends one of today's animated exports.
export const POST: APIRoute = async (context) => {
  const { request, url } = context;
  if (!isAllowedXClient(request, url)) {
    return new Response("Cross-site requests are not allowed.", { status: 403 });
  }
  const visitor = visitorOf(request, () => context.clientAddress);
  const retryAfter =
    isLimited(visitor) || (await limitVisitor("ANIMATED_EXPORT_LIMIT", context));
  if (retryAfter) {
    return json({ available: false, reason: "visitor", retryAfter }, 429);
  }
  const result = await quota(request, () => context.clientAddress, true);
  return json(result, result.available ? 200 : 429);
};

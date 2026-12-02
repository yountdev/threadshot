import type { APIRoute } from "astro";
import { env } from "cloudflare:workers";

import { limitVisitor } from "../../server/edge";
import { isSameOrigin } from "../../server/sameOrigin";
import { buildName, statsSample, writeStat } from "../../server/stats";
import { exportDataPoint, isStatsOn, parseExportEvent } from "../../lib/statsEvent";

const done = () => new Response(null, { status: 204, headers: { "Cache-Control": "no-store" } });

// Anonymous export counts from the page. The IP is used only for the rate
// limit and never stored; anything off-list is dropped without a word.
export const POST: APIRoute = async (context) => {
  const { request, url } = context;
  if (!isSameOrigin(request, url)) {
    return new Response(null, { status: 403 });
  }
  if (!isStatsOn(env.ANALYTICS) || (await limitVisitor("STATS_LIMIT", context))) {
    return done();
  }
  const text = await request.text().catch(() => "");
  if (text.length > 1024) {
    return done();
  }
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return done();
  }
  const event = parseExportEvent(body);
  if (event) {
    writeStat(exportDataPoint(event, buildName(), statsSample()));
  }
  return done();
};

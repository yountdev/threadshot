import type { APIRoute } from "astro";

import { limitVisitor } from "../../server/edge.ts";
import { readLimitedBody } from "../../server/img.ts";
import { isSameOrigin } from "../../server/sameOrigin.ts";
import { buildName, statsSample, writeStat } from "../../server/stats.ts";
import { workerEnv } from "../../server/workerEnv.ts";
import { exportDataPoint, isStatsOn, parseExportEvent } from "../../lib/statsEvent.ts";

const done = () => new Response(null, { status: 204, headers: { "Cache-Control": "no-store" } });

// Anonymous export counts from the page. The IP is used only for the rate
// limit and never stored; anything off-list is dropped without a word.
export const POST: APIRoute = async (context) => {
  const { request, url } = context;
  if (!isSameOrigin(request, url)) {
    return new Response(null, { status: 403 });
  }
  if (!isStatsOn(workerEnv().ANALYTICS) || (await limitVisitor("STATS_LIMIT", context))) {
    return done();
  }
  const bytes = await readLimitedBody(request, 1024).catch(() => null);
  if (!bytes) {
    return done();
  }
  const text = new TextDecoder().decode(bytes);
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

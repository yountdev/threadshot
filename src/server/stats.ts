import { env } from "cloudflare:workers";

import {
  animatedDataPoint,
  isStatsOn,
  loadDataPoint,
  parseSample,
  type AnimatedResult,
  type DataPoint,
  type LoadSource,
} from "../lib/statsEvent";

export const buildName = () => (__BUILD_VERSION__ ?? "dev").slice(0, 32);

export const statsSample = () => parseSample(env.STATS_SAMPLE);

// Counting must never break the request it rides on.
export const writeStat = (point: DataPoint) => {
  const dataset = env.EVENTS as AnalyticsEngineDataset | undefined;
  if (!dataset || !isStatsOn(env.ANALYTICS)) {
    return;
  }
  try {
    dataset.writeDataPoint(point);
  } catch {
    // Analytics Engine is best effort.
  }
};

export const countAnimated = (result: AnimatedResult) => {
  try {
    writeStat(animatedDataPoint(result, buildName()));
  } catch {
    // Best effort.
  }
};

// A post loaded from a site, whether or not Cloudflare's cache answered.
// Sampled like the page's export counts.
export const countLoad = (source: LoadSource, response: Response) => {
  try {
    const sample = statsSample();
    if (response.ok && Math.random() < 1 / sample) {
      writeStat(loadDataPoint(source, buildName(), sample));
    }
  } catch {
    // Best effort.
  }
  return response;
};


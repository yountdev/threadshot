// Coordinates the nightly cron jobs (shares + thumbnails) under a single
// shared subrequest budget, kept free of Cloudflare handler imports so tests
// can exercise the full scheduled flow directly.

import {
  CRON_SUBREQUEST_LIMIT,
  SubrequestBudget,
  THUMBNAIL_RESERVED_SUBREQUESTS,
} from "./cleanupBudget.ts";
import { pruneDailyQuotas } from "./exportQuota.ts";
import { cleanupShares, type ShareCleanupBucket, type ShareCleanupResult } from "./shareCleanup.ts";
import {
  cleanupThumbnails,
  type CleanupBucket,
  type CleanupCursor,
  type CleanupDb,
  type CleanupResult,
} from "./thumbnailCleanup.ts";

export const DAILY_QUOTA_RESERVED_SUBREQUESTS = 1;

export interface NightlyCleanupEnv {
  THUMBNAILS?: CleanupBucket;
  SHARES?: ShareCleanupBucket;
  DB?: CleanupDb;
  LIMITS?: CleanupCursor;
}

export interface NightlyCleanupOutcome {
  shares?: ShareCleanupResult;
  thumbnails?: CleanupResult;
  dailyQuotas?: { pruned: number };
  subrequests: number;
  remaining: number;
}

export const runNightlyCleanup = async (
  env: NightlyCleanupEnv,
  now = Date.now(),
  log: Pick<Console, "log" | "error"> = console
): Promise<NightlyCleanupOutcome> => {
  const budget = new SubrequestBudget(CRON_SUBREQUEST_LIMIT);
  const outcome: NightlyCleanupOutcome = { subrequests: 0, remaining: budget.remaining };
  if (!env.DB) {
    return outcome;
  }

  // Expired links come first: they are public, thumbnails are not.
  if (env.SHARES) {
    budget.reserve(
      (env.THUMBNAILS ? THUMBNAIL_RESERVED_SUBREQUESTS : 0) + DAILY_QUOTA_RESERVED_SUBREQUESTS
    );
    try {
      const shares = await cleanupShares(env.SHARES, env.DB, env.LIMITS ?? null, now, budget);
      outcome.shares = shares;
      log.log("share cleanup", JSON.stringify({ ...shares, subrequests: budget.used, remaining: budget.remaining }));
    } catch (error) {
      log.error("share cleanup failed", error);
    } finally {
      budget.reserve(0);
    }
  }

  if (env.THUMBNAILS) {
    budget.reserve(DAILY_QUOTA_RESERVED_SUBREQUESTS);
    try {
      const result = await cleanupThumbnails(env.THUMBNAILS, env.DB, env.LIMITS ?? null, now, budget);
      outcome.thumbnails = result;
      log.log("thumbnail cleanup", JSON.stringify({ ...result, subrequests: budget.used, remaining: budget.remaining }));
    } catch (error) {
      log.error("thumbnail cleanup failed", error);
    } finally {
      budget.reserve(0);
    }
  }

  if (budget.trySpend(1)) {
    try {
      const pruned = await pruneDailyQuotas(env.DB, new Date(now));
      outcome.dailyQuotas = { pruned };
      log.log("daily quota cleanup", JSON.stringify({ pruned, subrequests: budget.used, remaining: budget.remaining }));
    } catch (error) {
      log.error("daily quota cleanup failed", error);
    }
  }

  outcome.subrequests = budget.used;
  outcome.remaining = budget.remaining;
  return outcome;
};

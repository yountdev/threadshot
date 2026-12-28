import { handle } from "@astrojs/cloudflare/handler";

import { pruneDailyQuotas } from "./server/exportQuota.ts";
import { cleanupShares } from "./server/shareCleanup.ts";
import {
  cleanupThumbnails,
  type CleanupBucket,
  type CleanupCursor,
  type CleanupDb,
} from "./server/thumbnailCleanup.ts";

// Astro's request handler plus the nightly cron (triggers in wrangler.jsonc).
interface CronEnv {
  THUMBNAILS?: CleanupBucket;
  SHARES?: CleanupBucket;
  DB?: CleanupDb;
  LIMITS?: CleanupCursor;
}

export default {
  fetch: handle,
  async scheduled(_controller: unknown, env: CronEnv) {
    if (!env.DB) {
      return;
    }
    // Expired links come first: they are public, thumbnails are not.
    if (env.SHARES) {
      try {
        const shares = await cleanupShares(env.SHARES, env.DB, env.LIMITS ?? null, Date.now());
        console.log("share cleanup", JSON.stringify(shares));
      } catch (error) {
        console.error("share cleanup failed", error);
      }
    }
    if (env.THUMBNAILS) {
      try {
        const result = await cleanupThumbnails(env.THUMBNAILS, env.DB, env.LIMITS ?? null, Date.now());
        console.log("thumbnail cleanup", JSON.stringify(result));
      } catch (error) {
        console.error("thumbnail cleanup failed", error);
      }
    }
    try {
      const pruned = await pruneDailyQuotas(env.DB, new Date());
      console.log("daily quota cleanup", JSON.stringify({ pruned }));
    } catch (error) {
      console.error("daily quota cleanup failed", error);
    }
  },
};

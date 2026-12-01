import { handle } from "@astrojs/cloudflare/handler";

import {
  cleanupThumbnails,
  type CleanupBucket,
  type CleanupCursor,
  type CleanupDb,
} from "./server/thumbnailCleanup.ts";

// Astro's request handler plus the nightly cron (triggers in wrangler.jsonc).
interface CronEnv {
  THUMBNAILS?: CleanupBucket;
  DB?: CleanupDb;
  LIMITS?: CleanupCursor;
}

export default {
  fetch: handle,
  async scheduled(_controller: unknown, env: CronEnv) {
    if (!env.THUMBNAILS || !env.DB) {
      return;
    }
    const result = await cleanupThumbnails(env.THUMBNAILS, env.DB, env.LIMITS ?? null, Date.now());
    console.log("thumbnail cleanup", JSON.stringify(result));
  },
};

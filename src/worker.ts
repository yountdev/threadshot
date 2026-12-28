import { cleanupShares } from "./server/shareCleanup.ts";
import {
  cleanupThumbnails,
  type CleanupBucket,
  type CleanupCursor,
  type CleanupDb,
} from "./server/thumbnailCleanup.ts";

type FetchHandler = (
  request: Request,
  env: Cloudflare.Env,
  ctx: ExecutionContext
) => Promise<Response> | Response;

let fetchHandler: FetchHandler = () => {
  throw new Error("Cloudflare request handler is unavailable outside Workers.");
};
try {
  const cloudflareHandler = await import("@astrojs/cloudflare/handler");
  fetchHandler = cloudflareHandler.handle as FetchHandler;
} catch {
  // Running outside Cloudflare Workers (e.g. Node unit tests).
}

// Astro's request handler plus the nightly cron (triggers in wrangler.jsonc).
interface CronEnv {
  THUMBNAILS?: CleanupBucket;
  SHARES?: CleanupBucket;
  DB?: CleanupDb;
  LIMITS?: CleanupCursor;
}

export default {
  fetch: fetchHandler,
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
  },
};

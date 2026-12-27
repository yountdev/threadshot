import { handle } from "@astrojs/cloudflare/handler";

import { runNightlyCleanup, type NightlyCleanupEnv } from "./server/nightlyCleanup.ts";

// Astro's request handler plus the nightly cron (triggers in wrangler.jsonc).
export default {
  fetch: handle,
  async scheduled(_controller: unknown, env: NightlyCleanupEnv) {
    await runNightlyCleanup(env, Date.now());
  },
};

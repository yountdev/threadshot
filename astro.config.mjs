import cloudflare from "@astrojs/cloudflare";
import svelte from "@astrojs/svelte";
import tailwindcss from "@tailwindcss/vite";
import { defineConfig } from "astro/config";
import { execSync } from "node:child_process";

import { repository } from "./scripts/repository.mjs";
import { buildInfo } from "./scripts/version.mjs";
import { isPreviewBuild } from "./src/server/devLoginCore.ts";

// The public site URL, used for canonical links. It is threadshot.app unless
// SITE_URL overrides it (for a fork or a staging copy).
const siteDomain = process.env.SITE_URL || "threadshot.app";

// Cloudflare's Workers Builds names the commit it is building, and may not
// have a .git folder.
const fullCommit = () => {
  if (process.env.WORKERS_CI_COMMIT_SHA) {
    return process.env.WORKERS_CI_COMMIT_SHA;
  }
  try {
    return execSync("git rev-parse HEAD", { encoding: "utf8", stdio: "pipe" }).trim();
  } catch {
    return null;
  }
};

const commit = fullCommit();
const repo = repository(undefined, commit);
const build = buildInfo(commit);

export default defineConfig({
  site: /^https?:\/\//i.test(siteDomain) ? siteDomain : `https://${siteDomain}`,
  output: "server",
  devToolbar: { enabled: false },
  // No astro:assets images or Astro sessions are used, so the adapter needs no
  // Images or KV binding.
  adapter: cloudflare({ imageService: "passthrough" }),
  session: false,
  redirects: {
    "/get-a-key": "/docs/get-a-key",
    "/install-extension": "/docs/install-extension",
  },
  integrations: [svelte()],
  markdown: {
    shikiConfig: {
      // Matches the dark blocks that Shiki used by default before.
      theme: "github-dark",
      transformers: [
        {
          pre(node) {
            node.properties.tabindex = "0";
            node.properties.role = "region";
            node.properties["aria-label"] = "Code example";
          },
          span(node) {
            // Lift github-dark comment tokens (#6a737d, 3.04:1 on #24292e) to 5.34:1 for WCAG AA.
            if (typeof node.properties.style === "string") {
              node.properties.style = node.properties.style.replace(/#6a737d/gi, "#959da5");
            }
          },
        },
      ],
    },
  },
  vite: {
    plugins: [tailwindcss()],
    // Compiled in here because pages render per request in server output, where
    // a new Date() would be the time of the visit rather than of the build.
    define: {
      __BUILD_COMMIT__: JSON.stringify(commit),
      __BUILD_VERSION__: JSON.stringify(build.version),
      __BUILD_FEATURES__: JSON.stringify(build.features),
      __BUILD_TIME__: JSON.stringify(new Date().toISOString()),
      __REPOSITORY__: JSON.stringify(repo),
      __PREVIEW_BUILD__: JSON.stringify(isPreviewBuild(process.env.WORKERS_CI_BRANCH)),
    },
  },
});

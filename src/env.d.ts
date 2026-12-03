// Set at build time by vite.define in astro.config.mjs.
declare const __BUILD_COMMIT__: string | null;
declare const __BUILD_VERSION__: string | null;
// Titles of the feat commits not yet on main; null on main.
declare const __BUILD_FEATURES__: string | null;
declare const __BUILD_TIME__: string;
// The repository REPO_HOST picks: see scripts/repository.mjs.
declare const __REPOSITORY__: {
  host: "github" | "gitlab";
  name: string;
  url: string;
  cloneUrl: string;
  newIssueUrl: string;
  releasesUrl: string;
  archiveUrl: string;
};
// True only for a Workers Builds build of a branch other than main.
declare const __PREVIEW_BUILD__: boolean;

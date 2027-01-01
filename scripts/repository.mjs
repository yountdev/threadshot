// Where the source code lives, for the links, install commands and version
// count. REPO_HOST picks the host at build time: "github" (the default) or
// "gitlab". GitHub is the public repository.

const OWNER = "yountdev";
const SLUG = "threadshot";
const BRANCH = "main";
const COMMIT_SHA = /^[0-9a-f]{40}$/i;

/** @param {string} ref */
const hostUrls = (ref) => ({
  github: {
    name: "GitHub",
    url: `https://github.com/${OWNER}/${SLUG}`,
    newIssue: "/issues/new",
    releases: "/releases/latest",
    archive: `https://codeload.github.com/${OWNER}/${SLUG}/tar.gz/${ref}`,
  },
  gitlab: {
    name: "GitLab",
    url: `https://gitlab.com/${OWNER}/${SLUG}`,
    newIssue: "/-/issues/new",
    releases: "/-/releases/permalink/latest",
    // GitLab names the archive's top folder after the commit, so the installer
    // matches it with a wildcard.
    archive: `https://gitlab.com/${OWNER}/${SLUG}/-/archive/${ref}/${SLUG}-${ref}.tar.gz`,
  },
});

export const DEFAULT_REPO_HOST = "github";

/**
 * @param {string | undefined} host
 * @param {string | null | undefined} commit
 * @returns {{ host: "github" | "gitlab", name: string, url: string, cloneUrl: string, newIssueUrl: string, releasesUrl: string, archiveUrl: string }}
 */
export const repository = (host = process.env.REPO_HOST || DEFAULT_REPO_HOST, commit = null) => {
  const hosts = hostUrls(typeof commit === "string" && COMMIT_SHA.test(commit) ? commit : BRANCH);
  if (host !== "github" && host !== "gitlab") {
    throw new Error(`REPO_HOST must be "github" or "gitlab", not "${host}".`);
  }
  const { name, url, newIssue, releases, archive } = hosts[host];
  return {
    host,
    name,
    url,
    cloneUrl: `${url}.git`,
    newIssueUrl: url + newIssue,
    releasesUrl: url + releases,
    archiveUrl: archive,
  };
};

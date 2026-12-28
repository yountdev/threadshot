// The site's version, counted from conventional commits so nobody sets it by
// hand. The fork's first commit is v2.0.0, and each later commit bumps it:
//   breaking change        major
//   feat, fix              minor
//   anything else          patch
// As in semver, a bump resets the numbers to its right. Merges don't count.
//
// Run `node scripts/version.mjs` to print the current version.

import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { repository } from "./repository.mjs";

const FIRST_COMMIT = "f8e8e00891d3186f050cae44b548bb3cbb8e9f78";
/** @type {[number, number, number]} */
const FIRST_VERSION = [2, 0, 0];

/**
 * @param {string} cwd
 * @param {...string} args
 */
const git = (cwd, ...args) =>
  execFileSync("git", args, { cwd, encoding: "utf8", stdio: "pipe" });

const CONVENTIONAL = /^(\w+)(?:\([^)]*\))?(!)?:/;

/**
 * @param {[number, number, number]} version
 * @param {string} message
 * @returns {[number, number, number]}
 */
const bump = ([major, minor, patch], message) => {
  const [, type, bang] = CONVENTIONAL.exec(message) ?? [];
  if (bang || /^BREAKING[ -]CHANGE:/m.test(message)) {
    return [major + 1, 0, 0];
  }
  return type === "feat" || type === "fix"
    ? [major, minor + 1, 0]
    : [major, minor, patch + 1];
};

/**
 * @param {string} cwd
 * @param {string} commit
 */
const commitMessages = (cwd, commit) =>
  git(
    cwd,
    "log",
    "--reverse",
    "--topo-order",
    "--no-merges",
    "--format=%B%x00",
    `${FIRST_COMMIT}..${commit}`
  )
    .split("\0")
    .map((message) => message.trim())
    .filter(Boolean);

/**
 * @param {string} cwd
 * @param {string} commit
 */
const countFrom = (cwd, commit) =>
  commitMessages(cwd, commit).reduce(bump, FIRST_VERSION).join(".");

/** @param {string} cwd */
const hasFullHistory = (cwd) => {
  try {
    return (
      git(cwd, "rev-parse", "--is-shallow-repository").trim() === "false" &&
      git(cwd, "cat-file", "-t", FIRST_COMMIT).trim() === "commit"
    );
  } catch {
    return false;
  }
};

// A CI checkout can be shallow or have no .git at all, so a partial history
// would undercount. Commits alone are enough here, which keeps this clone small.
/**
 * @template T
 * @param {string} cwd
 * @param {(dir: string) => T} run
 * @returns {T}
 */
const withHistory = (cwd, run) => {
  if (hasFullHistory(cwd)) {
    return run(cwd);
  }
  const dir = mkdtempSync(join(tmpdir(), "threadshot-history-"));
  try {
    git(
      dir,
      "clone",
      "--quiet",
      "--bare",
      "--filter=tree:0",
      repository(undefined, undefined).cloneUrl,
      "."
    );
    return run(dir);
  } finally {
    rmSync(dir, { force: true, recursive: true });
  }
};

const MAIN_REFS = ["refs/remotes/origin/main", "refs/heads/main"];

// The titles of the feat commits a branch has that main doesn't, oldest first,
// so a preview says what it is for.
/**
 * @param {string} cwd
 * @param {string} commit
 */
const featuresFrom = (cwd, commit) => {
  const main = MAIN_REFS.find((ref) => {
    try {
      git(cwd, "rev-parse", "--verify", "--quiet", ref);
      return true;
    } catch {
      return false;
    }
  });
  if (!main) {
    return null;
  }
  const titles = git(cwd, "log", "--reverse", "--no-merges", "--format=%s", `${main}..${commit}`)
    .split("\n")
    .map((subject) => /^feat(?:\([^)]*\))?!?:\s*(.+)$/.exec(subject)?.[1])
    .filter((title) => typeof title === "string")
    .map((title) => title[0].toUpperCase() + title.slice(1));
  return titles.length ? titles.join(" · ") : null;
};

/** @param {string} cwd */
const currentBranch = (cwd) => {
  if (process.env.WORKERS_CI_BRANCH) {
    return process.env.WORKERS_CI_BRANCH;
  }
  try {
    return git(cwd, "rev-parse", "--abbrev-ref", "HEAD").trim();
  } catch {
    return null;
  }
};

// The version, and on a branch other than main, the features it previews.
/**
 * @param {string | undefined} commit
 * @param {string} [cwd]
 */
export const buildInfo = (commit, cwd = process.cwd()) => {
  if (!commit) {
    return { version: null, features: null };
  }
  const branch = currentBranch(cwd);
  try {
    return withHistory(cwd, (dir) => ({
      version: countFrom(dir, commit),
      features: branch && branch !== "main" ? featuresFrom(dir, commit) : null,
    }));
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.warn(`Could not read the build's history: ${message}`);
    return { version: null, features: null };
  }
};

/**
 * @param {string | undefined} commit
 * @param {string} [cwd]
 */
export const versionAt = (commit, cwd = process.cwd()) =>
  buildInfo(commit, cwd).version;

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  console.log(versionAt(process.env.WORKERS_CI_COMMIT_SHA ?? "HEAD"));
}

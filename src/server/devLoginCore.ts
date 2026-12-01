// Test-account sign-in for previews and local dev, with no Worker bindings so
// the tests can load it. Production builds compile the route out entirely.

export const DEV_TEST_USER_ID = "dev-test-user";

const PRODUCTION_HOSTS = new Set(["threadshot.app", "www.threadshot.app"]);
const MIN_TOKEN_LENGTH = 32;

// Only a Workers Builds build of a branch other than main. A build that names
// no branch (a local `astro build`, a hand deploy) leaves it off.
export const isPreviewBuild = (ciBranch: string | undefined) =>
  Boolean(ciBranch) && ciBranch !== "main";

const sameText = (a: string, b: string) => {
  const left = new TextEncoder().encode(a);
  const right = new TextEncoder().encode(b);
  let diff = left.length ^ right.length;
  for (let i = 0; i < Math.max(left.length, right.length); i++) {
    diff |= (left[i] ?? 0) ^ (right[i] ?? 0);
  }
  return diff === 0;
};

export const bearerToken = (header: string | null) =>
  header?.match(/^Bearer\s+(\S+)$/i)?.[1] ?? null;

export const devLoginAllowed = ({
  secret,
  provided,
  hostname,
}: {
  secret: unknown;
  provided: string | null;
  hostname: string;
}) =>
  typeof secret === "string" &&
  secret.length >= MIN_TOKEN_LENGTH &&
  typeof provided === "string" &&
  !PRODUCTION_HOSTS.has(hostname.toLowerCase()) &&
  sameText(secret, provided);

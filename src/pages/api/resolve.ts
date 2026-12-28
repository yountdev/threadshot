import { reply, redditRoute } from "../../server/redditRoute.ts";
import { resolveShareLink } from "../../server/resolveShare.ts";

const SAFE = /^[\w-]+$/;

// Turns a reddit.com/r/{sub}/s/{code} share link into a post.
export const POST = redditRoute(
  (body) => {
    const { sub, code } = body;
    return typeof sub === "string" &&
      typeof code === "string" &&
      SAFE.test(sub) &&
      SAFE.test(code)
      ? { sub, code }
      : null;
  },
  async ({ sub, code }, credentials) => {
    const resolved = await resolveShareLink(sub, code, credentials);
    return resolved ? reply(resolved) : reply({ error: "Could not resolve that Reddit share link." }, 404);
  }
);

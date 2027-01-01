import { readLimitedBody } from "../../server/img.ts";
import { explainStatus, redditFetch } from "../../server/reddit.ts";
import { reply, redditRoute } from "../../server/redditRoute.ts";
import { trimRedditThread } from "../../server/redditTrim.ts";
import { countLoad } from "../../server/stats.ts";

const SAFE = /^[\w-]+$/;
const SORTS = new Set(["best", "confidence", "top", "new", "controversial", "old", "qa", "random"]);
const MAX_REDDIT_RESPONSE_BYTES = 10 * 1024 * 1024;
const DEFAULT_COMMENT_LIMIT = 100;
const DEFAULT_COMMENT_DEPTH = 8;

export const POST = redditRoute(
  (body) => {
    const { sub, postId, commentId, sort = "confidence" } = body as Record<string, unknown>;
    const isValid =
      (!sub || (typeof sub === "string" && SAFE.test(sub))) &&
      typeof postId === "string" &&
      SAFE.test(postId) &&
      (!commentId || (typeof commentId === "string" && SAFE.test(commentId))) &&
      typeof sort === "string" &&
      SORTS.has(sort);
    return isValid
      ? {
          sub: typeof sub === "string" && sub ? sub : undefined,
          postId: postId as string,
          commentId: typeof commentId === "string" && commentId ? commentId : undefined,
          sort: sort as string,
        }
      : null;
  },
  async ({ sub, postId, commentId, sort }, credentials) => {
    const base = sub ? `/r/${sub}/comments/${postId}` : `/comments/${postId}`;
    const path = commentId
      ? `${base}/title/${commentId}.json?context=10000&raw_json=1&sr_detail=1&sort=${sort}`
      : `${base}/.json?raw_json=1&sr_detail=1&sort=${sort}&limit=${DEFAULT_COMMENT_LIMIT}&depth=${DEFAULT_COMMENT_DEPTH}`;
    const upstream = await redditFetch(path, credentials);
    if (!upstream.ok) {
      return reply({ error: explainStatus(upstream.status) }, upstream.status === 404 ? 404 : 502);
    }
    const bytes = await readLimitedBody(upstream, MAX_REDDIT_RESPONSE_BYTES).catch(() => null);
    if (bytes === null) {
      return reply({ error: "Reddit returned a response that was too large." }, 502);
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(new TextDecoder().decode(bytes));
    } catch {
      return reply({ error: "Reddit sent a thread this app can't read." }, 502);
    }
    const trimmed = trimRedditThread(parsed);
    if (!trimmed) {
      return reply({ error: "Reddit sent a thread this app can't read." }, 502);
    }
    return countLoad("reddit", reply(trimmed));
  }
);

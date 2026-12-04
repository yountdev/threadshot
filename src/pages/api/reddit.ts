import { explainStatus, redditFetch } from "../../server/reddit";
import { reply, redditRoute } from "../../server/redditRoute";
import { countLoad } from "../../server/stats";

const SAFE = /^[\w-]+$/;
const SORTS = new Set(["best", "confidence", "top", "new", "controversial", "old", "qa", "random"]);

export const POST = redditRoute(
  (body) => {
    const { sub, postId, commentId, sort = "confidence" } = body as Record<string, string | undefined>;
    const isValid =
      sub &&
      postId &&
      SAFE.test(sub) &&
      SAFE.test(postId) &&
      (!commentId || SAFE.test(commentId)) &&
      SORTS.has(sort);
    return isValid ? { sub, postId, commentId, sort } : null;
  },
  async ({ sub, postId, commentId, sort }, credentials) => {
    const path = commentId
      ? `/r/${sub}/comments/${postId}/title/${commentId}.json?context=10000&raw_json=1&sr_detail=1&sort=${sort}`
      : `/r/${sub}/comments/${postId}/.json?raw_json=1&sr_detail=1&sort=${sort}`;
    const upstream = await redditFetch(path, credentials);
    if (!upstream.ok) {
      return reply({ error: explainStatus(upstream.status) }, upstream.status === 404 ? 404 : 502);
    }
    return countLoad(
      "reddit",
      new Response(await upstream.text(), { headers: { "Content-Type": "application/json" } })
    );
  }
);

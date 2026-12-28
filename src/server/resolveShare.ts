import { explainStatus, redditFetch, type RedditCredentials } from "./reddit.ts";
import { UpstreamError } from "./upstream.ts";

const POST = /\/r\/([\w-]+)\/comments\/(\w+)(?:\/[^/]*)?(?:\/(\w+))?/;

export interface ResolvedPost {
  sub: string;
  postId: string;
  commentId: string | null;
}

// Resolves a reddit.com/r/{sub}/s/{code} share link to its sub/post/comment ids.
export const resolveShareLink = async (
  sub: string,
  code: string,
  credentials: RedditCredentials
): Promise<ResolvedPost | null> => {
  const upstream = await redditFetch(`/r/${sub}/s/${code}`, credentials, {
    redirect: "manual",
  });
  try {
    if (upstream.status >= 400 && upstream.status !== 404) {
      throw new UpstreamError(502, explainStatus(upstream.status));
    }
    const location = upstream.headers.get("location");
    if (!location) {
      return null;
    }
    let pathname: string;
    try {
      pathname = new URL(location, "https://www.reddit.com").pathname;
    } catch {
      return null;
    }
    const target = POST.exec(pathname);
    if (!target) {
      return null;
    }
    return { sub: target[1], postId: target[2], commentId: target[3] || null };
  } finally {
    await upstream.body?.cancel();
  }
};

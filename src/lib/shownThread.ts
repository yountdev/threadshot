import { withoutBots } from "../functions/util/isBot.ts";
import type { MoreChildren, RedditComment } from "../types/reddit";
import type { XPost } from "../types/x";

// What the card shows below the post, shared by the card and its alt text.

// X's own order is "top"; the others sort a copy.
export const shownXReplies = (
  replies: XPost[] | undefined,
  sort: "top" | "likes" | "new",
  count: number
) => {
  if (!replies) {
    return [];
  }
  const sorted =
    sort === "likes"
      ? replies.toSorted((a, b) => b.likes - a.likes)
      : sort === "new"
        ? replies.toSorted((a, b) => b.createdUtc - a.createdUtc)
        : replies;
  return sorted.slice(0, count);
};

export const shownComments = (
  comments: (RedditComment | MoreChildren)[],
  options: { showComments: boolean; hideBots: boolean; topLevelComments: number }
) =>
  options.showComments
    ? withoutBots(comments, options.hideBots)
        .slice(0, options.topLevelComments)
        .filter((comment): comment is RedditComment => comment.type === "comment")
    : [];

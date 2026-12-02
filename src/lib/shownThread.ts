import { withoutBots } from "../functions/util/isBot.ts";
import type { HnComment } from "../types/hn";
import type { PickNode } from "./pickComments";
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

const commentsOnly = (comments: (RedditComment | MoreChildren)[], hideBots: boolean) =>
  withoutBots(comments, hideBots).filter(
    (comment): comment is RedditComment => comment.type === "comment"
  );

export const redditPickTree = (
  comments: (RedditComment | MoreChildren)[],
  hideBots: boolean
): PickNode<RedditComment>[] =>
  commentsOnly(comments, hideBots).map((comment) => ({
    id: comment.id,
    item: comment,
    children: redditPickTree(comment.replyTree, hideBots),
  }));

export const hnPickTree = (comments: HnComment[]): PickNode<HnComment>[] =>
  comments.map((comment) => ({
    id: String(comment.id),
    item: comment,
    children: hnPickTree(comment.replies),
  }));

export const xPickTree = (
  replies: XPost[] | undefined,
  sort: "top" | "likes" | "new"
): PickNode<XPost>[] =>
  shownXReplies(replies, sort, Infinity).map((reply) => ({
    id: reply.id,
    item: reply,
    children: [],
  }));

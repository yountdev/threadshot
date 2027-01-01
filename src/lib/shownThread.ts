import { withoutBots } from "./bots.ts";
import type { HnComment } from "../types/hn";
import { pickEntries, type PickEntry, type PickNode } from "./pickComments.ts";
import type { MoreChildren, RedditComment } from "../types/reddit";
import type { XPost } from "../types/x";

const ACCOUNT_ID = /^t2_[a-z0-9]+$/i;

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

// Unique valid t2_ account IDs for the Reddit comments currently rendered on the card.
export const visibleRedditAuthorIds = (
  comments: (RedditComment | MoreChildren)[],
  options: {
    showComments: boolean;
    hideBots: boolean;
    topLevelComments: number;
    commentReplies: number;
    replyDepth: number;
    pickedIds: ReadonlySet<string> | null;
    isChoosing: boolean;
  }
): string[] => {
  if (!options.showComments) {
    return [];
  }
  const ids = new Set<string>();
  const addAuthor = (comment: RedditComment) => {
    if (typeof comment.author_fullname === "string" && ACCOUNT_ID.test(comment.author_fullname)) {
      ids.add(comment.author_fullname);
    }
  };
  if (options.pickedIds) {
    const walkEntries = (entries: PickEntry<RedditComment>[]) => {
      for (const entry of entries) {
        if (entry.kind === "comment") {
          addAuthor(entry.item);
          walkEntries(entry.replies);
        }
      }
    };
    const tree = redditPickTree(comments, options.hideBots);
    walkEntries(pickEntries(tree, options.pickedIds, options.isChoosing));
    return [...ids];
  }
  const walkComments = (list: RedditComment[], level: number) => {
    if (level > options.replyDepth) {
      return;
    }
    for (const comment of list) {
      addAuthor(comment);
      const replies = commentsOnly(comment.replyTree, options.hideBots).slice(
        0,
        options.commentReplies
      );
      walkComments(replies, level + 1);
    }
  };
  walkComments(shownComments(comments, options), 0);
  return [...ids];
};

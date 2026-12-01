import type { HnComment, HnStory, HnThread } from "../types/hn";
import { sanitizeHtml } from "./sanitizeHtml";

const MAX_DEPTH = 100;

const isComment = (value: unknown, depth = 0): value is HnComment => {
  const comment = value as Partial<HnComment> | null;
  return (
    typeof comment === "object" &&
    comment !== null &&
    typeof comment.id === "number" &&
    (comment.by === undefined || typeof comment.by === "string") &&
    typeof comment.time === "number" &&
    typeof comment.html === "string" &&
    Array.isArray(comment.replies) &&
    depth < MAX_DEPTH &&
    comment.replies.every((reply) => isComment(reply, depth + 1))
  );
};

const isStory = (value: unknown): value is HnStory => {
  const story = value as Partial<HnStory> | null;
  return (
    typeof story === "object" &&
    story !== null &&
    typeof story.id === "number" &&
    typeof story.title === "string" &&
    (story.by === undefined || typeof story.by === "string") &&
    typeof story.time === "number" &&
    typeof story.score === "number" &&
    typeof story.comments === "number" &&
    (story.url === undefined ||
      (typeof story.url === "string" && /^https?:\/\//.test(story.url))) &&
    (story.html === undefined || typeof story.html === "string")
  );
};

export const isHnThread = (value: unknown): value is HnThread => {
  const thread = value as Partial<HnThread> | null;
  return (
    typeof thread === "object" &&
    thread !== null &&
    isStory(thread.story) &&
    Array.isArray(thread.comments) &&
    thread.comments.every((comment) => isComment(comment)) &&
    (thread.focus === undefined || typeof thread.focus === "number")
  );
};

const cleanedComment = (comment: HnComment): HnComment => ({
  ...comment,
  html: sanitizeHtml(comment.html),
  replies: comment.replies.map(cleanedComment),
});

export const cleanedThread = (thread: HnThread): HnThread => ({
  ...thread,
  story: {
    ...thread.story,
    html: thread.story.html && sanitizeHtml(thread.story.html),
  },
  comments: thread.comments.map(cleanedComment),
});

export const fetchHnThread = async (
  id: string,
  signal?: AbortSignal,
): Promise<HnThread> => {
  const res = await fetch(`/api/hn?${new URLSearchParams({ id })}`, { signal });
  const body: unknown = await res.json().catch(() => null);
  if (!res.ok) {
    const message = (body as { error?: unknown } | null)?.error;
    throw new Error(
      typeof message === "string" ? message : `Request failed (${res.status})`,
    );
  }
  if (!isHnThread(body)) {
    throw new Error("Hacker News sent a post this app can't read.");
  }
  return cleanedThread(body);
};

// "example.com" for a story's link, as HN shows it beside the title.
export const hnSite = (url: string | undefined): string => {
  if (!url) {
    return "";
  }
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return "";
  }
};

export const hnItemUrl = (id: number) =>
  `https://news.ycombinator.com/item?id=${id}`;

// HN's own order, or every level oldest first. HN has no other sorts.
export const sortedHnComments = (
  comments: HnComment[],
  isOldFirst: boolean,
): HnComment[] =>
  isOldFirst
    ? comments
        .map((comment) => ({
          ...comment,
          replies: sortedHnComments(comment.replies, true),
        }))
        .sort((a, b) => a.time - b.time)
    : comments;

// The top-level comments the card shows. A link to one comment shows that
// comment whatever the count is set to.
export const shownHnComments = (
  thread: HnThread,
  options: {
    showComments: boolean;
    commentSort: string;
    topLevelComments: number;
  },
): HnComment[] =>
  options.showComments
    ? sortedHnComments(thread.comments, options.commentSort === "old").slice(
        0,
        thread.focus ? 1 : options.topLevelComments,
      )
    : [];

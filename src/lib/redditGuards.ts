import type {
  ListedRawComment,
  ListedRawSubmission,
  Listing,
} from "../types/reddit.ts";

// Profile pictures by account fullname (t2_...).
export type UserIcons = Record<string, string>;

export type RawThread = [
  Listing<ListedRawSubmission>,
  Listing<ListedRawComment>,
];

// Only https images; the image proxy narrows them further to Reddit's hosts.
export const isImageUrl = (value: unknown): value is string =>
  typeof value === "string" && value.startsWith("https://");

export const isUserIcons = (value: unknown): value is UserIcons =>
  typeof value === "object" &&
  value !== null &&
  !Array.isArray(value) &&
  Object.values(value).every(isImageUrl);

// Guards data that arrives from outside (a window message or #t= fragment)
// before it is parsed.
export const isRawThread = (value: unknown): value is RawThread => {
  if (!Array.isArray(value) || value.length < 2) {
    return false;
  }
  const [post, comments] = value as Array<{
    kind?: string;
    data?: { children?: Array<{ kind?: string; data?: unknown }> };
  }>;
  const submission = post?.data?.children?.[0];
  return (
    post?.kind === "Listing" &&
    Array.isArray(post.data?.children) &&
    submission?.kind === "t3" &&
    typeof submission.data === "object" &&
    submission.data !== null &&
    !Array.isArray(submission.data) &&
    comments?.kind === "Listing" &&
    Array.isArray(comments.data?.children)
  );
};

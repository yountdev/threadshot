import type {
  CommentSort,
  ListedRawComment,
  ListedRawSubmission,
  Listing,
  MoreChildren,
  RedditComment,
  RedditSubmission,
} from "../types/reddit";
import type { Credentials } from "./credentials.svelte";
import { parseComments, parseSubmission } from "./redditParse.ts";

export type RedditData = [
  RedditSubmission,
  Array<RedditComment | MoreChildren>,
];

type Comments = Array<RedditComment | MoreChildren>;

// reddit sorts server-side for real posts; the sample sorts itself the same
// way. "best" keeps the fixture's order. Pinned comments stay first in any sort.
const comparators: Record<
  CommentSort,
  ((a: RedditComment, b: RedditComment) => number) | null
> = {
  best: null,
  top: (a, b) => b.score - a.score,
  old: (a, b) => a.created_utc - b.created_utc,
  controversial: (a, b) =>
    (b.controversiality ?? 0) - (a.controversiality ?? 0) ||
    b.score - a.score,
};

export const sortComments = (list: Comments, sort: CommentSort): Comments => {
  const compare = comparators[sort];
  const sorted = list.map((item) =>
    item.type === "comment"
      ? { ...item, replyTree: sortComments(item.replyTree, sort) }
      : item
  );
  return compare
    ? sorted.sort((a, b) =>
        a.type === "comment" && b.type === "comment"
          ? Number(b.stickied) - Number(a.stickied) || compare(a, b)
          : 0
      )
    : sorted;
};

// Profile pictures by account fullname (t2_...).
export type UserIcons = Record<string, string>;

const prepareComments = (list: Comments, icons: UserIcons): Comments =>
  list.map((item) =>
    item.type === "comment"
      ? {
          ...item,
          authorIcon: iconFor(item.author_fullname, icons),
          replyTree: prepareComments(item.replyTree, icons),
        }
      : item
  );

const iconFor = (fullname: string | undefined, icons: UserIcons) =>
  (fullname && Object.hasOwn(icons, fullname) ? icons[fullname] : undefined);

// Only https images; the image proxy narrows them further to Reddit's hosts.
const isImageUrl = (value: unknown): value is string =>
  typeof value === "string" && value.startsWith("https://");

export const isUserIcons = (value: unknown): value is UserIcons =>
  typeof value === "object" &&
  value !== null &&
  !Array.isArray(value) &&
  Object.values(value).every(isImageUrl);

export const sanitizeUserIcons = (value: unknown): UserIcons => {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return {};
  }
  return Object.fromEntries(
    Object.entries(value).filter(([, url]) => isImageUrl(url))
  ) as UserIcons;
};

const MAX_ICON_USERS = 500;
const ACCOUNT_ID = /^t2_[a-z0-9]+$/i;

export const isAccountId = (value: unknown): value is string =>
  typeof value === "string" && ACCOUNT_ID.test(value);

// Every valid t2_ author in the thread, for looking up their profile pictures.
export const authorIds = (thread: RawThread): string[] => {
  const ids = new Set<string>();
  const walk = (node: unknown) => {
    if (Array.isArray(node)) {
      node.forEach(walk);
    } else if (node && typeof node === "object") {
      const { author_fullname } = node as { author_fullname?: unknown };
      if (isAccountId(author_fullname)) {
        ids.add(author_fullname);
      }
      Object.values(node).forEach(walk);
    }
  };
  walk(thread);
  return [...ids].slice(0, MAX_ICON_USERS);
};

// Attaches fetched profile pictures onto parsed comments without mutating them.
export const applyUserIcons = (list: Comments, icons: UserIcons): Comments =>
  list.map((item) =>
    item.type === "comment"
      ? {
          ...item,
          authorIcon: iconFor(item.author_fullname, icons) ?? item.authorIcon,
          replyTree: applyUserIcons(item.replyTree, icons),
        }
      : item
  );

// Parse a raw reddit thread (the sample, or data sent from Reddit) without
// sorting, so callers can cache the parsed tree and only re-run sortComments
// when the sort order changes. HTML is sanitized lazily on render and alt-text access.
export const parseRawThread = (
  thread: RawThread,
  icons: UserIcons = {}
): RedditData => {
  const [submissionListing, commentListing] = thread;
  const submission = parseSubmission(submissionListing.data.children[0].data);
  const community = submission.sr_detail;
  const subredditIcon = [community?.community_icon, community?.icon_img].find(
    isImageUrl
  );
  return [
    {
      ...submission,
      subredditIcon,
    },
    prepareComments(parseComments(commentListing.data.children), icons),
  ];
};

export const parseThread = (
  thread: RawThread,
  sort: CommentSort = "best",
  icons: UserIcons = {}
): RedditData => {
  const [submission, comments] = parseRawThread(thread, icons);
  return [submission, sortComments(comments, sort)];
};

// The bundled sample thread, parsed exactly like a real response. Loaded
// dynamically so sample fixture data stays out of the main Editor bundle.
export const loadSampleData = async (sort: CommentSort = "best"): Promise<RedditData> => {
  const { sampleRedditResponse } = await import("./sampleThread.ts");
  const [submission, comments] = parseThread(sampleRedditResponse(), sort);
  return [{ ...submission, subredditIcon: "/sample/woodworking.svg" }, comments];
};

// Guards data that arrives from outside (a window message or /api/reddit) before it is parsed.
export const isRawThread = (value: unknown): value is RawThread => {
  if (!Array.isArray(value) || value.length < 2) {
    return false;
  }
  const [post, comments] = value as Array<{
    kind?: string;
    data?: { children?: Array<{ kind?: string; data?: unknown }> };
  }>;
  const firstPost = post?.data?.children?.[0];
  return (
    post?.kind === "Listing" &&
    Array.isArray(post.data?.children) &&
    firstPost?.kind === "t3" &&
    typeof firstPost.data === "object" &&
    firstPost.data !== null &&
    !Array.isArray(firstPost.data) &&
    comments?.kind === "Listing" &&
    Array.isArray(comments.data?.children)
  );
};

export type RawThread = [
  Listing<ListedRawSubmission>,
  Listing<ListedRawComment>,
];

// A failure that came with an explanation from our own server. `code` is
// "credentials" when the visitor's Reddit credentials were the problem.
export class RedditRequestError extends Error {
  readonly code?: string;
  constructor(message: string, code?: string) {
    super(message);
    this.code = code;
  }
}

// What to load: a post by id, or a share link that has to be resolved first.
export interface ThreadTarget {
  subreddit: string | null;
  postId: string | null;
  commentId: string | null;
  shareCode: string | null;
}

const SORT_PARAM: Record<CommentSort, string> = {
  best: "confidence",
  top: "top",
  controversial: "controversial",
  old: "old",
};

// POST so the credentials stay out of URLs, logs and history.
const post = async <T>(
  endpoint: string,
  body: Record<string, unknown>,
  credentials: Credentials,
  signal?: AbortSignal
): Promise<T> => {
  const res = await fetch(endpoint, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ...body, credentials }),
    signal,
  });
  if (!res.ok) {
    const failure = await res.json().catch(() => null);
    throw new RedditRequestError(
      failure?.error ?? `Request failed (${res.status})`,
      failure?.code
    );
  }
  return res.json() as Promise<T>;
};

const resolvedShares = new Map<string, { postId: string; commentId: string | null }>();

const resolveShare = async (
  subreddit: string,
  shareCode: string,
  credentials: Credentials,
  signal?: AbortSignal
) => {
  const key = `${subreddit}/${shareCode}`;
  const cached = resolvedShares.get(key);
  if (cached) {
    return cached;
  }
  const resolved = await post<{ postId: string; commentId: string | null }>(
    "/api/resolve",
    { sub: subreddit, code: shareCode },
    credentials,
    signal
  );
  resolvedShares.set(key, resolved);
  return resolved;
};

export const fetchRedditData = async (
  target: ThreadTarget,
  sort: CommentSort,
  credentials: Credentials,
  signal?: AbortSignal
): Promise<RedditData> => {
  let { postId, commentId } = target;

  if (!postId && target.shareCode && target.subreddit) {
    const resolved = await resolveShare(
      target.subreddit,
      target.shareCode,
      credentials,
      signal
    );
    postId = resolved.postId;
    commentId = resolved.commentId;
  }
  if (!postId) {
    throw new RedditRequestError("That link does not point to a Reddit post.");
  }

  const thread = await post<unknown>(
    "/api/reddit",
    {
      sub: target.subreddit ?? undefined,
      postId,
      commentId: commentId ?? undefined,
      sort: SORT_PARAM[sort],
    },
    credentials,
    signal
  );
  if (!isRawThread(thread)) {
    throw new RedditRequestError("Reddit sent a thread this app can't read.");
  }
  return parseThread(thread, "best", {});
};

// Fetches profile pictures for a set of visible Reddit author account IDs.
export const fetchUserIcons = async (
  ids: string[],
  credentials: Credentials,
  signal?: AbortSignal
): Promise<UserIcons> => {
  const validIds = [...new Set(ids.filter(isAccountId))].slice(0, MAX_ICON_USERS);
  if (!validIds.length) {
    return {};
  }
  const icons = await post<unknown>(
    "/api/users",
    { ids: validIds },
    credentials,
    signal
  );
  return sanitizeUserIcons(icons);
};

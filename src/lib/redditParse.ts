import type {
  ListedRawComment,
  RawAward,
  RawComment,
  RawFlair,
  RawSubmission,
  RedditComment,
  RedditFlair,
  RedditLinkType,
  RedditSubmission,
} from "../types/reddit";

// Direct files on Reddit's image hosts, including GIFs. A link that merely
// ends in .png, or whose path happens to contain those letters, stays
// external: the proxy will not fetch that host, and the screenshot should use
// the preview Reddit already returned. post_hint "image" names these same
// hosts; it is not trusted on its own, because a crafted thread can set it.
const REDDIT_IMAGE_HOST = /^(i|preview)\.redd\.it$/;
const REDDIT_PREVIEW_HOST = /(^|\.)(redd\.it|redditmedia\.com|redditstatic\.com)$/;

const isRedditImage = (url: string | undefined): boolean => {
  if (!url?.startsWith("https://")) {
    return false;
  }
  try {
    return REDDIT_IMAGE_HOST.test(new URL(url).hostname);
  } catch {
    return false;
  }
};

const isAllowedRedditPreview = (url: string | undefined): boolean => {
  if (!url?.startsWith("https://")) {
    return false;
  }
  try {
    return REDDIT_PREVIEW_HOST.test(new URL(url).hostname);
  } catch {
    return false;
  }
};

// When an image post points at an external host such as Imgur, fall back to
// Reddit's hosted preview so /api/img does not reject the request.
export const redditImageUrl = (
  submission: Pick<RedditSubmission, "url" | "preview">
): string | undefined => {
  const { url } = submission;
  if (url && (isRedditImage(url) || url.startsWith("/sample/"))) {
    return url;
  }
  const preview = submission.preview?.images?.[0]?.source?.url;
  return isAllowedRedditPreview(preview) ? preview : undefined;
};

export const determineSubmissionType = ({
  is_self,
  is_video,
  url,
  is_gallery,
  crosspost_parent,
}: RawSubmission): RedditLinkType => {
  if (is_self) {
    return "self";
  }
  if (is_video) {
    return "video";
  }
  if (isRedditImage(url)) {
    return "image";
  }
  if (is_gallery) {
    return "album";
  }
  return crosspost_parent ? "crosspost" : "external";
};

export const MAX_COMMENT_DEPTH = 64;

const awardCount = (awards: RawAward[] | undefined): number => {
  if (!Array.isArray(awards)) {
    return 0;
  }
  return awards.reduce(
    (total, award) =>
      total + (typeof award?.count === "number" && Number.isFinite(award.count) ? award.count : 0),
    0
  );
};

export const parseFlair = (
  flair: RawFlair | undefined,
  textColor?: string | null,
  backgroundColor?: string | null,
  plainText?: string | null
): RedditFlair | undefined => {
  const parts = Array.isArray(flair) ? flair : [];
  const img = parts.find(
    (part) => typeof part?.u === "string" && part.u.startsWith("https://")
  )?.u;
  const richText = parts
    .map((part) => (typeof part?.t === "string" ? part.t : ""))
    .join("")
    .trim();
  const text = richText || (typeof plainText === "string" ? plainText.trim() : "");
  if (!img && !text) {
    return undefined;
  }
  return {
    img,
    text,
    textColor: textColor || undefined,
    backgroundColor: backgroundColor || undefined,
  };
};

export const parseSubmission = (submission: RawSubmission): RedditSubmission => ({
  type: "submission",
  id: submission.id,
  name: submission.name,
  subreddit: submission.subreddit,
  subreddit_name_prefixed: submission.subreddit_name_prefixed,
  title: submission.title,
  author: submission.author,
  author_fullname: submission.author_fullname,
  permalink: submission.permalink,
  domain: submission.domain,
  url: submission.url,
  created_utc: submission.created_utc,
  score: submission.score,
  num_comments: submission.num_comments,
  stickied: Boolean(submission.stickied),
  is_self: Boolean(submission.is_self),
  is_video: Boolean(submission.is_video),
  is_gallery: Boolean(submission.is_gallery),
  crosspost_parent: submission.crosspost_parent,
  selftext_html: submission.selftext_html,
  media: submission.media,
  preview: submission.preview,
  media_metadata: submission.media_metadata,
  gallery_data: submission.gallery_data,
  sr_detail: submission.sr_detail
    ? {
        community_icon: submission.sr_detail.community_icon,
        icon_img: submission.sr_detail.icon_img,
      }
    : undefined,
  linkType: determineSubmissionType(submission),
  flair: parseFlair(
    submission.link_flair_richtext,
    submission.link_flair_text_color,
    submission.link_flair_background_color,
    submission.link_flair_text
  ),
  userFlair: parseFlair(
    submission.author_flair_richtext,
    submission.author_flair_text_color,
    submission.author_flair_background_color,
    submission.author_flair_text
  ),
  awardCount:
    typeof submission.awardCount === "number" && Number.isFinite(submission.awardCount)
      ? submission.awardCount
      : awardCount(submission.all_awardings),
});

const replyChildrenOf = (replies: RawComment["replies"]): ListedRawComment[] => {
  if (!replies || typeof replies !== "object" || replies.kind !== "Listing") {
    return [];
  }
  const listing = replies as { data?: { children?: unknown } };
  return Array.isArray(listing.data?.children)
    ? (listing.data.children as ListedRawComment[])
    : [];
};

const parseComment = (comment: RawComment, depth: number): RedditComment => ({
  type: "comment",
  id: comment.id,
  name: comment.name,
  subreddit: comment.subreddit,
  author: comment.author,
  author_fullname: comment.author_fullname,
  permalink: comment.permalink,
  created_utc: comment.created_utc,
  score: comment.score,
  stickied: Boolean(comment.stickied),
  is_submitter: Boolean(comment.is_submitter),
  controversiality: comment.controversiality,
  body_html: typeof comment.body_html === "string" ? comment.body_html : "",
  flair: parseFlair(
    comment.author_flair_richtext,
    comment.author_flair_text_color,
    comment.author_flair_background_color,
    comment.author_flair_text
  ),
  replyTree: parseComments(replyChildrenOf(comment.replies), depth + 1),
  awardCount:
    typeof comment.awardCount === "number" && Number.isFinite(comment.awardCount)
      ? comment.awardCount
      : awardCount(comment.all_awardings),
});

// "More replies" stubs are dropped: the editor shows what the listing holds.
export const parseComments = (
  comments: ListedRawComment[] | undefined,
  depth = 0
): RedditComment[] => {
  if (depth >= MAX_COMMENT_DEPTH || !Array.isArray(comments)) {
    return [];
  }
  return comments.flatMap((item) =>
    item?.kind === "t1" && item.data && typeof item.data === "object"
      ? [parseComment(item.data, depth)]
      : []
  );
};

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
  const preview = submission.preview?.images[0]?.source.url;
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

const awardCount = (awards: RawAward[]) => awards.reduce((total, award) => total + award.count, 0);

const parseFlair = (
  flair: RawFlair | undefined,
  textColor: string,
  backgroundColor: string
): RedditFlair | undefined => {
  if (!flair?.length) {
    return undefined;
  }
  const img = flair.find((part) => part.u)?.u;
  const text = flair
    .map((part) => part.t ?? "")
    .join("")
    .trim();
  return img || text ? { img, text, textColor, backgroundColor } : undefined;
};

export const parseSubmission = (submission: RawSubmission): RedditSubmission => ({
  ...submission,
  type: "submission",
  linkType: determineSubmissionType(submission),
  flair:
    submission.link_flair_richtext &&
    submission.link_flair_text_color &&
    submission.link_flair_background_color
      ? parseFlair(
          submission.link_flair_richtext,
          submission.link_flair_text_color,
          submission.link_flair_background_color
        )
      : undefined,
  userFlair: parseFlair(
    submission.author_flair_richtext,
    submission.author_flair_text_color,
    submission.author_flair_background_color
  ),
  awardCount: awardCount(submission.all_awardings),
});

const parseComment = (comment: RawComment): RedditComment => ({
  ...comment,
  type: "comment",
  flair: parseFlair(
    comment.author_flair_richtext,
    comment.author_flair_text_color,
    comment.author_flair_background_color
  ),
  replyTree: comment.replies ? parseComments(comment.replies.data.children) : [],
  awardCount: awardCount(comment.all_awardings),
});

// "More replies" stubs are dropped: the editor shows what the listing holds.
export const parseComments = (comments: ListedRawComment[]): RedditComment[] =>
  comments.flatMap((item) => (item.kind === "t1" ? [parseComment(item.data)] : []));

import type {
  ListedRawComment,
  ListedRawSubmission,
  Listing,
  RawAward,
  RawComment,
  RawFlair,
  RawSubmission,
} from "../types/reddit";

const MAX_DEPTH = 64;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const countAwards = (awards: unknown): number => {
  if (!Array.isArray(awards)) {
    return 0;
  }
  return awards.reduce(
    (total, award) =>
      total +
      (isRecord(award) && typeof award.count === "number" && Number.isFinite(award.count)
        ? award.count
        : 0),
    0
  );
};

const trimFlair = (value: unknown): RawFlair | undefined => {
  if (!Array.isArray(value) || value.length === 0) {
    return undefined;
  }
  const parts: RawFlair = [];
  for (const item of value) {
    if (!isRecord(item)) {
      continue;
    }
    /* eslint-disable id-length -- Reddit's flair richtext keys */
    const entry: { e?: string; u?: string; t?: string } = {};
    if (typeof item.u === "string" && item.u.startsWith("https://")) {
      entry.u = item.u;
    }
    if (typeof item.t === "string") {
      entry.t = item.t;
    }
    /* eslint-enable id-length */
    if (entry.u || entry.t) {
      parts.push(entry);
    }
  }
  return parts.length ? parts : undefined;
};

const trimPreview = (preview: unknown): RawSubmission["preview"] => {
  if (!isRecord(preview) || !Array.isArray(preview.images) || preview.images.length === 0) {
    return undefined;
  }
  const first = preview.images[0];
  if (!isRecord(first)) {
    return undefined;
  }
  const source = isRecord(first.source) && typeof first.source.url === "string"
    ? {
        url: first.source.url,
        width: typeof first.source.width === "number" ? first.source.width : 0,
        height: typeof first.source.height === "number" ? first.source.height : 0,
      }
    : undefined;
  const mp4Source =
    isRecord(first.variants) &&
    isRecord(first.variants.mp4) &&
    isRecord(first.variants.mp4.source) &&
    typeof first.variants.mp4.source.url === "string"
      ? {
          url: first.variants.mp4.source.url,
          width:
            typeof first.variants.mp4.source.width === "number"
              ? first.variants.mp4.source.width
              : 0,
          height:
            typeof first.variants.mp4.source.height === "number"
              ? first.variants.mp4.source.height
              : 0,
        }
      : undefined;
  if (!source && !mp4Source) {
    return undefined;
  }
  return {
    images: [
      {
        source: source ?? { url: "", width: 0, height: 0 },
        resolutions: [],
        ...(mp4Source ? { variants: { mp4: { source: mp4Source } } } : {}),
      },
    ],
  };
};

const trimMedia = (media: unknown): RawSubmission["media"] => {
  if (!isRecord(media) || !isRecord(media.reddit_video)) {
    return undefined;
  }
  const video = media.reddit_video;
  if (typeof video.fallback_url !== "string" || !video.fallback_url) {
    return undefined;
  }
  return {
    reddit_video: {
      fallback_url: video.fallback_url,
      ...(typeof video.is_gif === "boolean" ? { is_gif: video.is_gif } : {}),
      ...(typeof video.duration === "number" ? { duration: video.duration } : {}),
    },
  };
};

const trimMediaMetadata = (metadata: unknown): RawSubmission["media_metadata"] => {
  if (!isRecord(metadata)) {
    return undefined;
  }
  const result: NonNullable<RawSubmission["media_metadata"]> = {};
  let hasEntries = false;
  for (const [id, item] of Object.entries(metadata)) {
    if (!isRecord(item) || !isRecord(item.s)) {
      continue;
    }
    /* eslint-disable id-length -- Reddit's media_metadata keys */
    const source: { u?: string; gif?: string; mp4?: string } = {};
    if (typeof item.s.u === "string" && item.s.u) {
      source.u = item.s.u;
    }
    if (typeof item.s.gif === "string" && item.s.gif) {
      source.gif = item.s.gif;
    }
    if (typeof item.s.mp4 === "string" && item.s.mp4) {
      source.mp4 = item.s.mp4;
    }
    if (source.u || source.gif || source.mp4) {
      result[id] = { s: source };
      hasEntries = true;
    }
    /* eslint-enable id-length */
  }
  return hasEntries ? result : undefined;
};

const trimGalleryData = (gallery: unknown): RawSubmission["gallery_data"] => {
  if (!isRecord(gallery) || !Array.isArray(gallery.items)) {
    return undefined;
  }
  const items = gallery.items.flatMap((item) =>
    isRecord(item) && typeof item.media_id === "string" && item.media_id
      ? [{ media_id: item.media_id }]
      : []
  );
  return items.length ? { items } : undefined;
};

const trimSrDetail = (srDetail: unknown): RawSubmission["sr_detail"] => {
  if (!isRecord(srDetail)) {
    return undefined;
  }
  const detail: NonNullable<RawSubmission["sr_detail"]> = {};
  if (typeof srDetail.community_icon === "string" && srDetail.community_icon) {
    detail.community_icon = srDetail.community_icon;
  }
  if (typeof srDetail.icon_img === "string" && srDetail.icon_img) {
    detail.icon_img = srDetail.icon_img;
  }
  return detail.community_icon || detail.icon_img ? detail : undefined;
};

const stringOrUndefined = (value: unknown): string | undefined =>
  typeof value === "string" ? value : undefined;

const numberOrZero = (value: unknown): number =>
  typeof value === "number" && Number.isFinite(value) ? value : 0;

const trimSubmission = (raw: Record<string, unknown>): RawSubmission => {
  const awards = countAwards(raw.all_awardings);
  const submission: RawSubmission = {
    id: stringOrUndefined(raw.id) ?? "",
    subreddit: stringOrUndefined(raw.subreddit) ?? "",
    subreddit_name_prefixed:
      stringOrUndefined(raw.subreddit_name_prefixed) ??
      `r/${stringOrUndefined(raw.subreddit) ?? ""}`,
    title: stringOrUndefined(raw.title) ?? "",
    author: stringOrUndefined(raw.author) ?? "",
    permalink: stringOrUndefined(raw.permalink) ?? "",
    domain: stringOrUndefined(raw.domain) ?? "",
    created_utc: numberOrZero(raw.created_utc),
    score: numberOrZero(raw.score),
    stickied: Boolean(raw.stickied),
    is_self: Boolean(raw.is_self),
    is_video: Boolean(raw.is_video),
    is_gallery: Boolean(raw.is_gallery),
    all_awardings: awards ? ([{ name: "", count: awards, resized_icons: [], resized_static_icons: [] }] satisfies RawAward[]) : [],
  };

  if (typeof raw.name === "string") {
    submission.name = raw.name;
  }
  if (typeof raw.author_fullname === "string") {
    submission.author_fullname = raw.author_fullname;
  }
  if (typeof raw.num_comments === "number" && Number.isFinite(raw.num_comments)) {
    submission.num_comments = raw.num_comments;
  }
  if (typeof raw.url === "string") {
    submission.url = raw.url;
  }
  if (typeof raw.selftext_html === "string" && raw.selftext_html) {
    submission.selftext_html = raw.selftext_html;
  }
  if (typeof raw.crosspost_parent === "string" && raw.crosspost_parent) {
    submission.crosspost_parent = raw.crosspost_parent;
  }
  const linkFlair = trimFlair(raw.link_flair_richtext);
  if (linkFlair) {
    submission.link_flair_richtext = linkFlair;
  }
  if (typeof raw.link_flair_text === "string" && raw.link_flair_text) {
    submission.link_flair_text = raw.link_flair_text;
  }
  if (typeof raw.link_flair_text_color === "string" && raw.link_flair_text_color) {
    submission.link_flair_text_color = raw.link_flair_text_color;
  }
  if (typeof raw.link_flair_background_color === "string" && raw.link_flair_background_color) {
    submission.link_flair_background_color = raw.link_flair_background_color;
  }
  const authorFlair = trimFlair(raw.author_flair_richtext);
  if (authorFlair) {
    submission.author_flair_richtext = authorFlair;
  }
  if (typeof raw.author_flair_text === "string" && raw.author_flair_text) {
    submission.author_flair_text = raw.author_flair_text;
  }
  if (typeof raw.author_flair_text_color === "string" && raw.author_flair_text_color) {
    submission.author_flair_text_color = raw.author_flair_text_color;
  }
  if (typeof raw.author_flair_background_color === "string" && raw.author_flair_background_color) {
    submission.author_flair_background_color = raw.author_flair_background_color;
  }
  const media = trimMedia(raw.media);
  if (media) {
    submission.media = media;
  }
  const preview = trimPreview(raw.preview);
  if (preview) {
    submission.preview = preview;
  }
  const mediaMetadata = trimMediaMetadata(raw.media_metadata);
  if (mediaMetadata) {
    submission.media_metadata = mediaMetadata;
  }
  const galleryData = trimGalleryData(raw.gallery_data);
  if (galleryData) {
    submission.gallery_data = galleryData;
  }
  const srDetail = trimSrDetail(raw.sr_detail);
  if (srDetail) {
    submission.sr_detail = srDetail;
  }
  return submission;
};

const trimComments = (children: unknown, depth = 0): ListedRawComment[] => {
  if (depth >= MAX_DEPTH || !Array.isArray(children)) {
    return [];
  }
  const result: ListedRawComment[] = [];
  for (const item of children) {
    if (!isRecord(item) || item.kind !== "t1" || !isRecord(item.data)) {
      continue;
    }
    const raw = item.data;
    const awards = countAwards(raw.all_awardings);
    const comment: RawComment = {
      id: stringOrUndefined(raw.id) ?? "",
      subreddit: stringOrUndefined(raw.subreddit) ?? "",
      author: stringOrUndefined(raw.author) ?? "",
      permalink: stringOrUndefined(raw.permalink) ?? "",
      created_utc: numberOrZero(raw.created_utc),
      score: numberOrZero(raw.score),
      stickied: Boolean(raw.stickied),
      is_submitter: Boolean(raw.is_submitter),
      body_html: stringOrUndefined(raw.body_html) ?? "",
      all_awardings: awards ? ([{ name: "", count: awards, resized_icons: [], resized_static_icons: [] }] satisfies RawAward[]) : [],
    };
    if (typeof raw.name === "string") {
      comment.name = raw.name;
    }
    if (typeof raw.author_fullname === "string") {
      comment.author_fullname = raw.author_fullname;
    }
    if (typeof raw.controversiality === "number" && Number.isFinite(raw.controversiality)) {
      comment.controversiality = raw.controversiality;
    }
    const authorFlair = trimFlair(raw.author_flair_richtext);
    if (authorFlair) {
      comment.author_flair_richtext = authorFlair;
    }
    if (typeof raw.author_flair_text === "string" && raw.author_flair_text) {
      comment.author_flair_text = raw.author_flair_text;
    }
    if (typeof raw.author_flair_text_color === "string" && raw.author_flair_text_color) {
      comment.author_flair_text_color = raw.author_flair_text_color;
    }
    if (typeof raw.author_flair_background_color === "string" && raw.author_flair_background_color) {
      comment.author_flair_background_color = raw.author_flair_background_color;
    }
    if (
      isRecord(raw.replies) &&
      raw.replies.kind === "Listing" &&
      isRecord(raw.replies.data) &&
      Array.isArray(raw.replies.data.children)
    ) {
      const trimmedReplies = trimComments(raw.replies.data.children, depth + 1);
      if (trimmedReplies.length) {
        comment.replies = {
          kind: "Listing",
          data: { modhash: "", children: trimmedReplies },
        };
      }
    }
    result.push({ kind: "t1", data: comment });
  }
  return result;
};

// Projects an upstream Reddit thread JSON array into a compact RawThread
// containing only the fields the editor renders.
export const trimRedditThread = (
  raw: unknown
): [Listing<ListedRawSubmission>, Listing<ListedRawComment>] | null => {
  if (!Array.isArray(raw) || raw.length < 2) {
    return null;
  }
  const [postListing, commentListing] = raw;
  if (
    !isRecord(postListing) ||
    postListing.kind !== "Listing" ||
    !isRecord(postListing.data) ||
    !Array.isArray(postListing.data.children) ||
    !isRecord(commentListing) ||
    commentListing.kind !== "Listing" ||
    !isRecord(commentListing.data) ||
    !Array.isArray(commentListing.data.children)
  ) {
    return null;
  }
  const firstPost = postListing.data.children[0];
  if (!isRecord(firstPost) || firstPost.kind !== "t3" || !isRecord(firstPost.data)) {
    return null;
  }
  return [
    {
      kind: "Listing",
      data: {
        modhash: "",
        children: [{ kind: "t3", data: trimSubmission(firstPost.data) }],
      },
    },
    {
      kind: "Listing",
      data: {
        modhash: "",
        children: trimComments(commentListing.data.children, 0),
      },
    },
  ];
};

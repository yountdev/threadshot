export interface Listing<T> {
  kind: "Listing";
  data: {
    after?: string | null;
    before?: string | null;
    modhash: string;
    children: Array<T>;
  };
}

export interface RedditContent {
  author_flair_richtext?: RawFlair;
  author_flair_background_color?: string | null;
  author_flair_text_color?: "dark" | "light" | string | null;
  author_flair_text?: string | null;
  link_flair_richtext?: RawFlair;
  link_flair_background_color?: string | null;
  link_flair_text_color?: string | null;
  link_flair_text?: string | null;
  all_awardings?: Array<RawAward>;
  awardCount?: number;
  created_utc: number;
  created?: number;
  id: string;
  name?: string;
  subreddit: string;
  user_reports?: string[];
  saved?: boolean;
  gilded?: number;
  hidden?: boolean;
  upvote_ratio?: number;
  score: number;
  author: string;
  author_fullname?: string;
  permalink: string;
  spoiler?: boolean;
  archived?: boolean;
  stickied: boolean;
}

export interface RawAward {
  name: string;
  count: number;
  resized_icons: Array<{ url: string; width: number; height: number }>;
  resized_static_icons: Array<{ url: string; width: number; height: number }>;
}

export interface RawComment extends RedditContent {
  parent_id?: string; // technically parent fullname
  is_submitter: boolean;
  controversiality?: number;
  body_html: string;
  depth?: number;
  replies?: Listing<ListedRawComment> | "" | Record<string, unknown>;
}

export type ListedRawComment =
  | {
      kind: "t1";
      data: CommentType["t1"];
    }
  | {
      kind: "more";
      data: CommentType["more"];
    };

export type CommentType = {
  t1: RawComment;
  more: RawMoreChildren;
};

export type PreviewEntry = {
  url: string;
  width: number;
  height: number;
};

export interface RawSubmission extends RedditContent {
  subreddit_name_prefixed: string;
  num_comments?: number;
  title: string;
  domain: string;
  is_self: boolean;
  locked?: boolean;
  selftext_html?: string;
  is_original_content?: boolean;
  clicked?: boolean;
  thumbnail?: string;
  is_video: boolean;
  media?: {
    reddit_video?: {
      fallback_url: string;
      is_gif?: boolean;
      duration?: number;
      has_audio?: boolean;
      dash_url?: string;
      hls_url?: string;
    };
  } | null;
  preview?: {
    images?: {
      source?: PreviewEntry;
      resolutions?: PreviewEntry[];
      // A GIF post also has an MP4 copy of the GIF here.
      variants?: { mp4?: { source?: PreviewEntry } };
    }[];
  };
  url?: string;
  // "image" for a file on i.redd.it. Not used alone: a crafted thread can set it.
  post_hint?: string;
  is_gallery: boolean;
  // `s` is missing when Reddit could not process the item. Animated items use
  // gif or mp4 instead of u. gallery_data.items is the order on the post.
  media_metadata?: {
    [key: string]: {
      s?: { u?: string; gif?: string; mp4?: string };
    };
  };
  gallery_data?: { items?: Array<{ media_id?: string }> };
  crosspost_parent?: string;
  // Present when the thread is requested with sr_detail.
  sr_detail?: { community_icon?: string; icon_img?: string };
}

export interface ListedRawSubmission {
  kind: "t3";
  data: RawSubmission;
}

export interface RawMoreChildren {
  count: number;
  name: string;
  id: string;
  parent_id: string;
  depth: number;
  children: Array<string>;
}

export interface MoreChildren extends RawMoreChildren {
  type: "more";
}

export interface RedditSubmission extends RawSubmission {
  type: "submission";
  linkType: RedditLinkType;
  flair?: RedditFlair;
  userFlair?: RedditFlair;
  awardCount: number;
  subredditIcon?: string;
}

export interface RedditComment extends RawComment {
  type: "comment";
  replyTree: Array<RedditComment | MoreChildren>;
  flair?: RedditFlair;
  awardCount: number;
  authorIcon?: string;
}

export type RedditLinkType =
  | "self"
  | "video"
  | "image"
  | "album"
  | "external"
  | "crosspost";

export type RawFlair = Array<{ e?: string; u?: string; t?: string }>;
export interface RedditFlair {
  img?: string;
  text?: string;
  textColor?: string;
  backgroundColor?: string;
}

export const SORT_TYPES = ["best", "top", "controversial", "old"] as const;
type CommentSortTuple = typeof SORT_TYPES;
export type CommentSort = CommentSortTuple[number];

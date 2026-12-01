import type { XPost } from "./x";

// A Bluesky post and its replies, as /api/bsky sends them. Posts take the
// shape of a post on X, so the X card shows them. A post's id is its record
// key, and the author's handle is the rest of its link.
export interface BskyThread {
  post: XPost;
  replies: XPost[];
}

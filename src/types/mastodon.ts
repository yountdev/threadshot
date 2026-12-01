import type { XPost } from "./x";

// A post on Mastodon, or a server that speaks its API, as /api/mastodon sends
// it: drawn as a post on X is, with the server's own name for it.
export interface MastodonThread {
  post: XPost;
  // Direct replies to the post, in the order the server lists them.
  replies: XPost[];
  // The post's link on the server it was loaded from.
  sourceUrl: string;
}

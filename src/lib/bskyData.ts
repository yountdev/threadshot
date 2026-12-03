import type { BskyThread } from "../types/bsky";
import { fetchChecked } from "./apiFetch";
import { cleanedXPost, isXThread } from "./xData";

// "alice.bsky.social/3kxyz…", as the editor's address carries a post.
export const parseBskyRef = (ref: string): { actor: string; rkey: string } | null => {
  const [actor, rkey, ...rest] = ref.split("/");
  return actor && rkey && !rest.length ? { actor: actor.toLowerCase(), rkey } : null;
};

export const bskyPostUrl = (handle: string, rkey: string) =>
  `https://bsky.app/profile/${handle}/post/${rkey}`;

export const fetchBskyThread = async (ref: string, signal?: AbortSignal): Promise<BskyThread> => {
  const target = parseBskyRef(ref);
  if (!target) {
    throw new Error("That does not look like a link to a post on Bluesky.");
  }
  const thread = await fetchChecked(
    `/api/bsky?${new URLSearchParams(target)}`,
    isXThread,
    "Bluesky sent a post this app can't read.",
    signal
  );
  return { post: cleanedXPost(thread.post), replies: thread.replies.map(cleanedXPost) };
};

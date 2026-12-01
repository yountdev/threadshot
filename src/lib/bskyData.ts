import type { BskyThread } from "../types/bsky";
import { cleanedXPost, isXPost } from "./xData";

export const isBskyThread = (value: unknown): value is BskyThread => {
  const thread = value as Partial<BskyThread> | null;
  return (
    typeof thread === "object" &&
    thread !== null &&
    isXPost(thread.post) &&
    Array.isArray(thread.replies) &&
    thread.replies.every((reply) => isXPost(reply))
  );
};

// "alice.bsky.social/3kxyz…", as the editor's address carries a post.
export const parseBskyRef = (ref: string): { actor: string; rkey: string } | null => {
  const [actor, rkey, ...rest] = ref.split("/");
  return actor && rkey && !rest.length ? { actor: actor.toLowerCase(), rkey } : null;
};

export const bskyPostUrl = (handle: string, rkey: string) =>
  `https://bsky.app/profile/${handle}/post/${rkey}`;

export const fetchBskyThread = async (
  ref: string,
  signal?: AbortSignal,
): Promise<BskyThread> => {
  const target = parseBskyRef(ref);
  if (!target) {
    throw new Error("That does not look like a link to a post on Bluesky.");
  }
  const res = await fetch(`/api/bsky?${new URLSearchParams(target)}`, { signal });
  const body: unknown = await res.json().catch(() => null);
  if (!res.ok) {
    const message = (body as { error?: unknown } | null)?.error;
    throw new Error(
      typeof message === "string" ? message : `Request failed (${res.status})`,
    );
  }
  if (!isBskyThread(body)) {
    throw new Error("Bluesky sent a post this app can't read.");
  }
  return { post: cleanedXPost(body.post), replies: body.replies.map(cleanedXPost) };
};

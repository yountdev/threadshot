import type { XPost } from "../types/x";
import { fetchChecked } from "./apiFetch.ts";
import { isPoll } from "./pollData.ts";

const isHttpsUrl = (value: unknown) =>
  value === undefined || (typeof value === "string" && value.startsWith("https://"));

const isXPost = (value: unknown, depth = 0): value is XPost => {
  const post = value as Partial<XPost> | null;
  return (
    typeof post === "object" &&
    post !== null &&
    typeof post.id === "string" &&
    typeof post.html === "string" &&
    (post.fullHtml === undefined || typeof post.fullHtml === "string") &&
    (post.communityNote === undefined || typeof post.communityNote === "string") &&
    (post.lang === undefined || typeof post.lang === "string") &&
    typeof post.createdUtc === "number" &&
    typeof post.author?.name === "string" &&
    typeof post.author.handle === "string" &&
    isHttpsUrl(post.author.avatar) &&
    Array.isArray(post.media) &&
    post.media.every(
      (item) =>
        typeof item === "object" &&
        item !== null &&
        typeof item.url === "string" &&
        isHttpsUrl(item.url) &&
        isHttpsUrl(item.video) &&
        isHttpsUrl(item.longVideo) &&
        (item.alt === undefined || typeof item.alt === "string")
    ) &&
    isHttpsUrl(post.card?.image) &&
    (post.poll === undefined || isPoll(post.poll)) &&
    // The main post, up to three posts above it and a quote of the top one.
    depth < 5 &&
    (post.quoted === undefined || isXPost(post.quoted, depth + 1)) &&
    (post.parent === undefined || isXPost(post.parent, depth + 1))
  );
};

// A post and its replies, as the Bluesky and Mastodon routes send them.
export const isXThread = (value: unknown): value is { post: XPost; replies: XPost[] } => {
  const thread = value as { post?: unknown; replies?: unknown } | null;
  return (
    typeof thread === "object" &&
    thread !== null &&
    isXPost(thread.post) &&
    Array.isArray(thread.replies) &&
    thread.replies.every((reply) => isXPost(reply))
  );
};

export const fetchXPost = async (id: string, signal?: AbortSignal): Promise<XPost> =>
  fetchChecked(
    `/api/x?${new URLSearchParams({ id })}`,
    isXPost,
    "X sent a post this app can't read.",
    signal
  );

export const fetchXReplies = async (
  id: string,
  signal?: AbortSignal
): Promise<XPost[]> => {
  const res = await fetch(`/api/x-replies?${new URLSearchParams({ id })}`, { signal });
  const body: unknown = await res.json().catch(() => null);
  if (!res.ok || !Array.isArray(body)) {
    throw new Error("Could not load the replies.");
  }
  return body.filter((reply) => isXPost(reply));
};

// Null when X has no translation for the post.
export const fetchXTranslation = async (
  id: string,
  lang: string,
  signal?: AbortSignal
): Promise<{ html: string; from: string } | null> => {
  const res = await fetch(`/api/x-translate?${new URLSearchParams({ id, lang })}`, { signal });
  const body = (await res.json().catch(() => null)) as { html?: unknown; from?: unknown } | null;
  if (!res.ok || (typeof body?.html !== "string" && body?.html !== null)) {
    throw new Error("Could not load the translation.");
  }
  if (body.html === null) {
    return null;
  }
  return { html: body.html, from: typeof body.from === "string" ? body.from : "" };
};

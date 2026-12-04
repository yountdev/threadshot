import type { XPost } from "../types/x";
import { sanitizeHtml } from "./sanitizeHtml";

const isHttpsUrl = (value: unknown) =>
  value === undefined || (typeof value === "string" && value.startsWith("https://"));

export const isXPost = (value: unknown, depth = 0): value is XPost => {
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
        isHttpsUrl(item?.url) &&
        isHttpsUrl(item.video) &&
        (item.alt === undefined || typeof item.alt === "string")
    ) &&
    isHttpsUrl(post.card?.image) &&
    // The main post, up to three posts above it and a quote of the top one.
    depth < 5 &&
    (post.quoted === undefined || isXPost(post.quoted, depth + 1)) &&
    (post.parent === undefined || isXPost(post.parent, depth + 1))
  );
};

export const cleanedXPost = (post: XPost): XPost => ({
  ...post,
  html: sanitizeHtml(post.html),
  fullHtml: post.fullHtml && sanitizeHtml(post.fullHtml),
  communityNote: post.communityNote && sanitizeHtml(post.communityNote),
  quoted: post.quoted && cleanedXPost(post.quoted),
  parent: post.parent && cleanedXPost(post.parent),
});

export const fetchXPost = async (
  id: string,
  signal?: AbortSignal
): Promise<XPost> => {
  const res = await fetch(`/api/x?${new URLSearchParams({ id })}`, { signal });
  const body: unknown = await res.json().catch(() => null);
  if (!res.ok) {
    const message = (body as { error?: unknown } | null)?.error;
    throw new Error(typeof message === "string" ? message : `Request failed (${res.status})`);
  }
  if (!isXPost(body)) {
    throw new Error("X sent a post this app can't read.");
  }
  return cleanedXPost(body);
};

export const fetchXReplies = async (
  id: string,
  signal?: AbortSignal
): Promise<XPost[]> => {
  const res = await fetch(`/api/x-replies?${new URLSearchParams({ id })}`, { signal });
  const body: unknown = await res.json().catch(() => null);
  if (!res.ok || !Array.isArray(body)) {
    throw new Error("Could not load the replies.");
  }
  return body.filter((reply) => isXPost(reply)).map(cleanedXPost);
};

// Null when X has no translation for the post.
export const fetchXTranslation = async (
  id: string,
  lang: string,
  signal?: AbortSignal
): Promise<string | null> => {
  const res = await fetch(`/api/x-translate?${new URLSearchParams({ id, lang })}`, { signal });
  const body = (await res.json().catch(() => null)) as { html?: unknown } | null;
  if (!res.ok || (typeof body?.html !== "string" && body?.html !== null)) {
    throw new Error("Could not load the translation.");
  }
  return body.html === null ? null : sanitizeHtml(body.html);
};

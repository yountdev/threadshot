import { mastodonParam, type MastodonRef } from "./mastodon";
import type { MastodonThread } from "../types/mastodon";
import { cleanedXPost, isXPost } from "./xData";

const isThread = (value: unknown): value is MastodonThread => {
  const thread = value as Partial<MastodonThread> | null;
  return (
    typeof thread === "object" &&
    thread !== null &&
    isXPost(thread.post) &&
    Array.isArray(thread.replies) &&
    thread.replies.every((reply) => isXPost(reply)) &&
    typeof thread.sourceUrl === "string" &&
    thread.sourceUrl.startsWith("https://")
  );
};

export const fetchMastodonThread = async (
  ref: MastodonRef,
  signal?: AbortSignal
): Promise<MastodonThread> => {
  const res = await fetch(`/api/mastodon?${new URLSearchParams({ post: mastodonParam(ref) })}`, {
    signal,
  });
  const body: unknown = await res.json().catch(() => null);
  if (!res.ok) {
    const message = (body as { error?: unknown } | null)?.error;
    throw new Error(typeof message === "string" ? message : `Request failed (${res.status})`);
  }
  if (!isThread(body)) {
    throw new Error("That server sent a post this app can't read.");
  }
  return {
    ...body,
    post: cleanedXPost(body.post),
    replies: body.replies.map(cleanedXPost),
  };
};

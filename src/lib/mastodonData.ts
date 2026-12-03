import type { MastodonThread } from "../types/mastodon";
import { fetchChecked } from "./apiFetch";
import { mastodonParam, type MastodonRef } from "./mastodon";
import { cleanedXPost, isXThread } from "./xData";

const isThread = (value: unknown): value is MastodonThread =>
  isXThread(value) &&
  typeof (value as Partial<MastodonThread>).sourceUrl === "string" &&
  (value as MastodonThread).sourceUrl.startsWith("https://");

export const fetchMastodonThread = async (
  ref: MastodonRef,
  signal?: AbortSignal
): Promise<MastodonThread> => {
  const thread = await fetchChecked(
    `/api/mastodon?${new URLSearchParams({ post: mastodonParam(ref) })}`,
    isThread,
    "That server sent a post this app can't read.",
    signal
  );
  return { ...thread, post: cleanedXPost(thread.post), replies: thread.replies.map(cleanedXPost) };
};

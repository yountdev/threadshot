import type { MastodonThread } from "../types/mastodon";
import { fetchChecked } from "./apiFetch.ts";
import { mastodonParam, type MastodonRef } from "./mastodon.ts";
import { isXThread } from "./xData.ts";

const isThread = (value: unknown): value is MastodonThread =>
  isXThread(value) &&
  typeof (value as Partial<MastodonThread>).sourceUrl === "string" &&
  (value as MastodonThread).sourceUrl.startsWith("https://");

export const fetchMastodonThread = async (
  ref: MastodonRef,
  signal?: AbortSignal
): Promise<MastodonThread> =>
  fetchChecked(
    `/api/mastodon?${new URLSearchParams({ post: mastodonParam(ref) })}`,
    isThread,
    "That server sent a post this app can't read.",
    signal
  );

import type { XMedia } from "../types/x";
import { account } from "./account.svelte";

// Accounts allowed 5-minute exports get the sharper MP4 of a long video.
export const xVideoOf = (item: Pick<XMedia, "video" | "longVideo">) =>
  (account.user?.longVideos && item.longVideo) || item.video;

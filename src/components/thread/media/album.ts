import type { RawSubmission } from "../../../types/reddit";

export interface AlbumItem {
  id: string;
  url: string;
  // An animated item's MP4 copy, which plays in a GIF or MP4 export.
  video?: string;
}

const sourceUrl = (
  source: { u?: string; gif?: string; mp4?: string } | undefined
): string | undefined => {
  const url = source?.u || source?.gif;
  return typeof url === "string" && url ? url : undefined;
};

// Gallery order comes from gallery_data. Items Reddit marked invalid have no
// `s`, and animated ones use `gif` for the image slot (with optional `mp4` for video).
export const albumItems = (
  submission: Pick<RawSubmission, "media_metadata" | "gallery_data">
): AlbumItem[] => {
  const metadata = submission.media_metadata ?? {};
  const ordered = submission.gallery_data?.items
    ?.map((item) => item.media_id)
    .filter((id): id is string => typeof id === "string" && id.length > 0);
  const ids = ordered?.length ? ordered : Object.keys(metadata);
  const items: AlbumItem[] = [];
  for (const id of ids) {
    const source = metadata[id]?.s;
    const url = sourceUrl(source);
    if (url) {
      const video = isRedditMp4(source?.mp4) ? source.mp4 : undefined;
      items.push(video ? { id, url, video } : { id, url });
    }
  }
  return items;
};

const REDDIT_MEDIA_HOST = /^(i|preview|external-preview)\.redd\.it$/;

const isRedditMp4 = (url: unknown): url is string => {
  if (typeof url !== "string" || !url.startsWith("https://")) {
    return false;
  }
  try {
    return REDDIT_MEDIA_HOST.test(new URL(url).hostname);
  } catch {
    return false;
  }
};

// A GIF posted as a picture plays from the MP4 copy Reddit makes of it.
export const gifVideo = (
  submission: Pick<RawSubmission, "url" | "preview">
): string | undefined => {
  let isGif: boolean;
  try {
    isGif = new URL(submission.url ?? "").pathname.toLowerCase().endsWith(".gif");
  } catch {
    return undefined;
  }
  const mp4 = submission.preview?.images?.[0]?.variants?.mp4?.source?.url;
  return isGif && isRedditMp4(mp4) ? mp4 : undefined;
};

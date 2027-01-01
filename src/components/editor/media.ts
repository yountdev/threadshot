import { redditImageUrl } from "../../lib/redditParse";
import type { RedditSubmission } from "../../types/reddit";
import type { XPost } from "../../types/x";
import { albumItems, gifVideo } from "../thread/media/album";
import { proxiedImageSrc, xImageSrc } from "../thread/media/proxy";
import { isVideoUrl } from "../thread/media/videoFrame";
import { xVideoOf } from "../../lib/xVideo";

// A picture the options can show, hide and crop, keyed by its original URL,
// and the video its frame can be picked from.
export interface EditorMedia {
  key: string;
  src: string;
  isVideo?: boolean;
  isGif?: boolean;
  video?: string;
  duration?: number;
}

// On X that includes the quoted post's pictures, while it is shown.
export const xMedia = (post: XPost, withQuoted = true): EditorMedia[] => {
  const items = [...post.media, ...((withQuoted && post.quoted?.media) || [])];
  return [...new Map(items.map((item) => [item.url, item])).values()].flatMap((item) => {
    const src = item.url !== item.video ? xImageSrc(item.url, "small") : undefined;
    const url = xVideoOf(item);
    const video = isVideoUrl(url) ? url : undefined;
    return src
      ? [
          {
            key: item.url,
            src,
            isVideo: Boolean(video),
            isGif: item.type === "gif",
            video,
            duration: item.duration,
          },
        ]
      : [];
  });
};

export const redditMedia = (submission: RedditSubmission | undefined): EditorMedia[] => {
  if (submission?.linkType === "image") {
    const imageUrl = redditImageUrl(submission);
    const src = proxiedImageSrc(imageUrl);
    if (!imageUrl || !src) {
      return [];
    }
    const video = gifVideo(submission);
    return [
      video ? { key: imageUrl, src, isVideo: true, isGif: true, video } : { key: imageUrl, src },
    ];
  }
  const videoUrl = submission?.media?.reddit_video?.fallback_url;
  const previewUrl = submission?.preview?.images?.[0]?.source?.url;
  if (submission?.linkType === "video" && isVideoUrl(videoUrl) && previewUrl) {
    const src = proxiedImageSrc(previewUrl);
    const isGif = Boolean(submission.media?.reddit_video?.is_gif);
    const duration = submission.media?.reddit_video?.duration;
    return src ? [{ key: videoUrl, src, isVideo: true, isGif, video: videoUrl, duration }] : [];
  }
  if (submission?.linkType === "album") {
    return albumItems(submission).flatMap((item) => {
      const src = proxiedImageSrc(item.url);
      if (!src) {
        return [];
      }
      return item.video
        ? [{ key: item.url, src, isVideo: true, isGif: true, video: item.video }]
        : [{ key: item.url, src }];
    });
  }
  return [];
};

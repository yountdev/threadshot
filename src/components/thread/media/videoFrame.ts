import { isSignedProxyUrl, proxiedImageSrc } from "./proxy.ts";

// Reddit's thumbnail is a video's first frame, so a video that opens on black
// gets a black thumbnail. The browser can take a better frame from the video
// itself, or let a frame be picked by hand. X's videos, Reddit's GIF MP4s, and
// Mastodon's videos load through the same-origin media proxy, which keeps a copy
// (src/server/mediaCache.ts). v.redd.it allows cross-origin reads, so it
// loads directly.

// Average brightness out of 255, below which a frame counts as black.
const BLACK_LUMA = 12;
const TIMEOUT_MS = 10000;

// Thread data can come from a crafted link, so only Reddit's and X's video
// hosts, plus HMAC-signed Mastodon video proxy URLs, load.
const VIDEO_URL = /^https:\/\/(v\.redd\.it|video\.twimg\.com)\//;
// The MP4 copies of Reddit GIFs sit on its image hosts.
const PROXIED_VIDEO_URL = /^https:\/\/(i|preview|external-preview)\.redd\.it\//;

export const isVideoUrl = (url: string | undefined): url is string =>
  url !== undefined &&
  (VIDEO_URL.test(url) || PROXIED_VIDEO_URL.test(url) || isSignedProxyUrl(url, "video"));

export const videoFetchUrl = (url: string) =>
  (!url.startsWith("https://v.redd.it/") && proxiedImageSrc(url)) || url;

// The last video fetched whole, so exporting again doesn't download it again.
let lastVideo: { url: string; blob: Promise<Blob> } | undefined;

export const fetchVideo = async (url: string) => {
  if (!isVideoUrl(url)) {
    throw new Error("That video is not from Reddit, X, or Mastodon.");
  }
  if (lastVideo?.url !== url) {
    const blob = fetch(videoFetchUrl(url)).then((res) => {
      if (!res.ok) {
        throw new Error(`The video host returned ${res.status}.`);
      }
      return res.blob();
    });
    lastVideo = { url, blob };
    blob.catch(() => {
      if (lastVideo?.blob === blob) {
        lastVideo = undefined;
      }
    });
  }
  return lastVideo.blob;
};

export const loadVideo = async (url: string) => videoFetchUrl(url);

export const releaseVideo = (src: string) => {
  if (src.startsWith("blob:")) {
    URL.revokeObjectURL(src);
  }
};

export const isBlack = (source: CanvasImageSource) => {
  const canvas = document.createElement("canvas");
  canvas.width = 32;
  canvas.height = 18;
  const context = canvas.getContext("2d", { willReadFrequently: true });
  if (!context) {
    return false;
  }
  context.drawImage(source, 0, 0, canvas.width, canvas.height);
  const { data } = context.getImageData(0, 0, canvas.width, canvas.height);
  let total = 0;
  for (let i = 0; i < data.length; i += 4) {
    total += 0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2];
  }
  return total / (data.length / 4) < BLACK_LUMA;
};

const once = (video: HTMLVideoElement, event: string) =>
  new Promise<void>((resolve, reject) => {
    const cleanup = () => {
      video.removeEventListener(event, onEvent);
      video.removeEventListener("error", onError);
    };
    const onEvent = () => {
      cleanup();
      resolve();
    };
    const onError = () => {
      cleanup();
      reject(video.error);
    };
    video.addEventListener(event, onEvent, { once: true });
    video.addEventListener("error", onError, { once: true });
  });

export const seek = (video: HTMLVideoElement, time: number) => {
  if (video.readyState >= 2 && video.currentTime === time && !video.seeking) {
    return Promise.resolve();
  }
  const seeked = once(video, "seeked");
  video.currentTime = time;
  return seeked;
};

export const capture = (video: HTMLVideoElement) => {
  const canvas = document.createElement("canvas");
  canvas.width = video.videoWidth;
  canvas.height = video.videoHeight;
  canvas.getContext("2d")?.drawImage(video, 0, 0);
  return canvas.toDataURL("image/jpeg", 0.92);
};

export const firstLitFrame = async (video: HTMLVideoElement): Promise<string | null> => {
  if (video.readyState < 2) {
    await once(video, "loadeddata");
  }
  const fallback = capture(video);
  const { duration } = video;
  if (!Number.isFinite(duration) || duration <= 0) {
    return fallback;
  }
  const maxSeek = Math.max(0, duration - Math.min(0.1, duration * 0.1));
  const candidates = new Set(
    [1, duration * 0.25, duration * 0.5, duration * 0.75].map((time) => Math.min(time, maxSeek))
  );
  for (const time of candidates) {
    await seek(video, time);
    if (!isBlack(video)) {
      return capture(video);
    }
  }
  return fallback;
};

// The first frame worth showing as a data URL, or null if there isn't one, such
// as when the browser won't load the video.
export const videoFrame = async (url: string): Promise<string | null> => {
  const video = document.createElement("video");
  video.crossOrigin = "anonymous";
  video.muted = true;
  video.playsInline = true;
  video.preload = "auto";
  video.src = videoFetchUrl(url);

  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), TIMEOUT_MS);
  });
  try {
    return await Promise.race([firstLitFrame(video), timeout]);
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
    video.removeAttribute("src");
    video.load();
  }
};

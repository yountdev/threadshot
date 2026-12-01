import { domToBlob, domToCanvas } from "modern-screenshot";

import { account } from "./account.svelte";
import { exportFileName, type AltResult } from "./altText";
import { isTooLong, VIDEO_GIF_MAX_SECONDS, type AnimatedKind } from "./animated";
import { videoDuration } from "./videoDuration";
import { captureOptions } from "./capture";
import { thumbnailFrom, thumbnailFromBlob } from "./thumbnail";

import type { RedactStyle } from "../functions/util/censorText";
import {
  formatCommentTimestamp,
  formatTimestamp,
  type DateFormat,
  type TimeDisplay,
  type TimeFormat,
} from "../functions/util/format";
import type { CommentSort } from "../types/reddit";
import { exportScale, type FrameBackground } from "./frame";
import {
  DEFAULTS_KEY,
  readStoredDefaults,
  SAVED_OPTIONS,
  type SavedOption,
  takeReopenSettings,
} from "./savedOptions";

export type ScreenshotTheme = "light" | "dark";
export type PostBodyMode = "full" | "snippet" | "off";
export type AnimatedStatus = "available" | "signin" | "unavailable";

// A crop is the part of the picture kept, as fractions of its full width and
// height, with the shape that part has in pixels (width over height).
export interface MediaCrop {
  x: number;
  y: number;
  width: number;
  height: number;
  aspect: number;
}

// A frame picked from a video or GIF to show in its place: where it was taken
// from, in seconds, and the frame itself as a data URL.
export interface MediaFrame {
  time: number;
  src: string;
}

// The picture being cropped, and the video its frame can be picked from.
export interface CropTarget {
  key: string;
  src: string;
  video?: string;
}

// The post on screen, for export history. Samples have none.
export interface OpenPost {
  sourceUrl: string;
  title: string;
}

const PREVIEW_ID = "reddit-preview";


// Touch devices share the image, since a download lands in the Files app.
export const isTouchDevice = () => matchMedia("(pointer: coarse)").matches;

export const canShareFile = (file: File) =>
  navigator.canShare?.({ files: [file] }) ?? false;

const isCancelled = (error: unknown) =>
  error instanceof DOMException && error.name === "AbortError";

// Shared editor state. The editor is a single client-only island, so one
// module-level instance is enough.
class EditorState {
  theme = $state<ScreenshotTheme>("light");
  hideWatermark = $state(false);
  imageColumns = $state(3);
  // Pictures are keyed by their original URL, which is unique within a post.
  hiddenMedia = $state<string[]>([]);
  mediaCrops = $state<Record<string, MediaCrop>>({});
  mediaFrames = $state<Record<string, MediaFrame>>({});
  cropping = $state<CropTarget | null>(null);
  postBody = $state<PostBodyMode>("full");
  // The snippet shown in the image, and the text highlighted to become it.
  bodySnippet = $state<string | null>(null);
  bodySelection = $state<string | null>(null);
  isCensorUsernames = $state(false);
  isCensorSubreddits = $state(false);
  redactStyle = $state<RedactStyle>("box");
  hidePostTags = $state(false);
  hideUserFlair = $state(false);
  showSubredditIcon = $state(false);
  showProfileIcons = $state(false);
  // X posts look bare without pictures, so they start on there.
  showXProfileIcons = $state(true);
  // What a reply's parent and a quoted post show beside their picture.
  xInlineNames = $state<"both" | "name" | "handle">("both");
  showParentPost = $state(true);
  showFullText = $state(true);
  showCommunityNote = $state(true);
  // X posts had no replies at first, so they stay off until asked for.
  showXReplies = $state(false);
  xReplyCount = $state(2);
  xReplySort = $state<"top" | "likes" | "new">("top");
  showLogo = $state(false);
  hideBots = $state(true);
  showComments = $state(true);
  topLevelComments = $state(2);
  commentReplies = $state(1);
  replyDepth = $state(3);
  commentSort = $state<CommentSort>("best");
  showDate = $state(true);
  dateFormat = $state<DateFormat>("short");
  timeDisplay = $state<TimeDisplay>("today");
  timeFormat = $state<TimeFormat>("12h");
  // A background around the card, sized for a network or an aspect ratio.
  frameEnabled = $state(false);
  framePreset = $state("instagram");
  frameBackground = $state<FrameBackground>("color");
  frameColor = $state("linear-gradient(135deg, #ff9a5a, #ff4f81)");
  framePadding = $state(32);
  frameRadius = $state(16);
  frameShadow = $state(true);
  frameBlur = $state(24);
  frameDim = $state(20);
  isDownloading = $state(false);
  // How far an animated export has got, from 0 to 1, while one is running.
  animatedProgress = $state<number | null>(null);
  // Animated exports need an account. "unavailable" once the server says no
  // more for now, either for this account or for the whole site.
  animatedStatus = $state<AnimatedStatus>("available");
  // The finished image, shown in full when the share sheet could not open.
  exported = $state<{ file: File; url: string } | null>(null);
  post = $state<OpenPost | null>(null);
  // Alt text for the card on screen, and the start of the export's file name.
  alt = $state<AltResult | null>(null);

  constructor() {
    this.loadDefaults();
    // A post reopened from history keeps the settings it was exported with.
    const reopened = takeReopenSettings();
    if (reopened) {
      this.applyDefaults(reopened);
    }
    // Otherwise an account's defaults win over this browser's once they arrive,
    // on the first load only, so signing in later keeps what was just set.
    // Skipped if an option was changed before the account loaded.
    const initial = JSON.stringify(this.defaultsSnapshot());
    let isFirstLoad = true;
    account.onChange((user) => {
      const isUntouched = JSON.stringify(this.defaultsSnapshot()) === initial;
      if (isFirstLoad && user?.settings && !reopened && isUntouched) {
        this.applyDefaults(user.settings);
      }
      isFirstLoad = false;
    });
  }

  private loadDefaults() {
    this.applyDefaults(readStoredDefaults());
  }

  private applyDefaults(saved: Record<string, unknown>) {
    const options = this as unknown as Record<SavedOption, unknown>;
    for (const key of SAVED_OPTIONS) {
      if (typeof saved[key] === typeof options[key]) {
        options[key] = saved[key];
      }
    }
  }

  defaultsSnapshot = () =>
    Object.fromEntries(SAVED_OPTIONS.map((key) => [key, this[key]]));

  // Saves to this browser and, when signed in, to the account.
  saveDefaults = async (): Promise<"account" | "browser" | "account-failed" | "failed"> => {
    const options = this.defaultsSnapshot();
    let isLocal = true;
    try {
      localStorage.setItem(DEFAULTS_KEY, JSON.stringify(options));
    } catch {
      isLocal = false;
    }
    if (account.isSignedIn) {
      if (await account.saveSettings(options)) {
        return "account";
      }
      return isLocal ? "account-failed" : "failed";
    }
    return isLocal ? "browser" : "failed";
  };

  // How many settings only shown in Advanced have been moved off their default.
  get changedAdvancedCount() {
    return [
      this.commentSort !== "best",
      this.xReplySort !== "top",
      this.commentReplies !== 1,
      this.replyDepth !== 3,
      !this.hideBots,
      this.dateFormat !== "short",
      this.timeDisplay !== "today",
      this.timeFormat !== "12h",
      this.redactStyle !== "box",
      this.hidePostTags,
      this.hideUserFlair,
      this.showLogo,
      this.showSubredditIcon,
      this.showProfileIcons,
      !this.showXProfileIcons,
      this.xInlineNames !== "both",
      this.imageColumns !== 3,
      this.hiddenMedia.length > 0,
      Object.keys(this.mediaCrops).length > 0,
      Object.keys(this.mediaFrames).length > 0,
      this.frameEnabled && this.framePadding !== 32,
      this.frameEnabled && this.frameRadius !== 16,
      this.frameEnabled && !this.frameShadow,
    ].filter(Boolean).length;
  }

  isMediaShown = (key: string) => !this.hiddenMedia.includes(key);

  // An animated export shows a single piece of media, so the rest are hidden.
  showOnlyMedia = (key: string, keys: string[]) => {
    this.hiddenMedia = keys.filter((other) => other !== key);
  };

  toggleMedia = (key: string) => {
    this.hiddenMedia = this.isMediaShown(key)
      ? [...this.hiddenMedia, key]
      : this.hiddenMedia.filter((hidden) => hidden !== key);
  };

  openCrop = (key: string, src: string, video?: string) => {
    this.cropping = { key, src, video };
  };

  setFrame = (key: string, frame: MediaFrame | null) => {
    const rest = { ...this.mediaFrames };
    delete rest[key];
    this.mediaFrames = frame ? { ...rest, [key]: frame } : rest;
  };

  // A crop of the whole picture is kept, so a picture its frame would cut
  // down can be shown in full.
  setCrop = (key: string, crop: MediaCrop | null) => {
    const rest = { ...this.mediaCrops };
    delete rest[key];
    this.mediaCrops = crop ? { ...rest, [key]: crop } : rest;
  };

  timestamp = (createdUtc: number) => formatTimestamp(createdUtc, this);
  commentTimestamp = (createdUtc: number, postUtc: number) =>
    formatCommentTimestamp(createdUtc, postUtc, this);

  // iOS often refuses to share once rendering has used up the tap, so if this
  // fails the image is shown with its own Share button, which is a new tap.
  // False when the person closed the share sheet without sharing.
  private sendToTouchDevice = async (file: File) => {
    if (canShareFile(file)) {
      try {
        await navigator.share({ files: [file] });
        return true;
      } catch (error) {
        if (isCancelled(error)) {
          return false;
        }
      }
    }
    this.exported = { file, url: URL.createObjectURL(file) };
    return true;
  };

  shareExported = async () => {
    if (!this.exported) {
      return;
    }
    try {
      await navigator.share({ files: [this.exported.file] });
      this.closeExported();
    } catch (error) {
      if (!isCancelled(error)) {
        alert("Sharing did not work. Press and hold the image to save it.");
      }
    }
  };

  closeExported = () => {
    if (this.exported) {
      URL.revokeObjectURL(this.exported.url);
      this.exported = null;
    }
  };

  private findPreview = () => {
    const node = document.getElementById(PREVIEW_ID);
    if (!node) {
      throw new Error("Can't find the preview to generate an image from.");
    }
    return node;
  };

  private deliver = async (blob: Blob, extension: "png" | AnimatedKind) => {
    const name = exportFileName(this.alt?.slug ?? "", extension);
    const isDelivered = isTouchDevice()
      ? await this.sendToTouchDevice(new File([blob], name, { type: blob.type }))
      : this.saveFile(blob, name);
    if (isDelivered && this.post) {
      // A still of the card is taken now, before the preview can change while
      // the export is being recorded.
      const user = account.user;
      const wantsThumbnail = user?.historyEnabled && user.thumbnailsEnabled && user.thumbnailsAvailable;
      const thumbnail = wantsThumbnail ? this.makeThumbnail(blob, extension) : null;
      thumbnail?.catch(() => {});
      account.recordExport(
        { ...this.post, kind: extension, settings: this.defaultsSnapshot() },
        thumbnail ? () => thumbnail : undefined
      );
    }
  };

  // A PNG shrinks itself; GIFs and videos use a small still of the card.
  private makeThumbnail = async (
    blob: Blob,
    extension: "png" | AnimatedKind
  ): Promise<Blob | null> => {
    if (extension === "png") {
      return thumbnailFromBlob(blob);
    }
    const node = this.findPreview();
    return thumbnailFrom(await domToCanvas(node, captureOptions(node, 240 / node.offsetWidth)));
  };

  private saveFile = (blob: Blob, name: string) => {
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.download = name;
    link.href = url;
    link.click();
    // Revoking at once cancels the download in some WebKit versions.
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
    return true;
  };

  download = async () => {
    this.isDownloading = true;
    try {
      const node = this.findPreview();
      // A frame asks for its network's width in pixels.
      const blob = await domToBlob(
        node,
        captureOptions(
          node,
          exportScale(node.offsetWidth, Number(node.dataset.exportWidth) || undefined)
        )
      );
      await this.deliver(blob, "png");
    } catch (error) {
      alert(error instanceof Error ? error.message : "Something went wrong");
    } finally {
      this.isDownloading = false;
    }
  };

  // Any answer but a yes or "sign in", including the site being down or over
  // its own Cloudflare limits, turns the feature off.
  private askAnimated = async (method: "GET" | "POST"): Promise<AnimatedStatus> => {
    try {
      const res = await fetch("/api/animated", { method });
      const body = await res.json();
      if (res.ok && body.available === true) {
        return "available";
      }
      return body.reason === "signin" ? "signin" : "unavailable";
    } catch {
      return "unavailable";
    }
  };

  checkAnimated = async () => {
    this.animatedStatus = await this.askAnimated("GET");
  };

  // Reddit gives video lengths in whole seconds, so the real length is read
  // before an export is counted against the daily limit.
  private checkVideoGifLength = async () => {
    const url = this.findPreview().querySelector<HTMLElement>("[data-video]")?.dataset.video;
    const seconds = url ? await videoDuration(url) : null;
    if (seconds === null) {
      throw new Error(
        "Couldn't read this video's length, so it can't be saved as a GIF. Try MP4 instead."
      );
    }
    if (isTooLong("gif", seconds, true)) {
      throw new Error(`Only videos up to ${VIDEO_GIF_MAX_SECONDS} seconds can be saved as a GIF.`);
    }
  };

  // The card with its GIFs and videos playing. The encoders are large, so
  // they load only when asked for.
  downloadAnimated = async (kind: AnimatedKind, fromVideo = false) => {
    this.isDownloading = true;
    this.animatedProgress = 0;
    try {
      if (fromVideo) {
        await this.checkVideoGifLength();
      }
      const status = await this.askAnimated("POST");
      if (status !== "available") {
        this.animatedStatus = status;
        if (status === "signin") {
          account.openSheet("GIF and MP4 exports need an account. It's free.");
        }
        if (status === "unavailable") {
          // A per-minute limit passes; the daily caps keep it off.
          setTimeout(this.checkAnimated, 60_000);
        }
        return;
      }
      const node = this.findPreview();
      const { exportAnimated } = await import("./animatedExport");
      const blob = await exportAnimated(
        node,
        kind,
        this.mediaCrops,
        (fraction) => {
          this.animatedProgress = fraction;
        },
        fromVideo
      );
      await this.deliver(blob, kind);
    } catch (error) {
      alert(error instanceof Error ? error.message : "Something went wrong");
    } finally {
      this.isDownloading = false;
      this.animatedProgress = null;
    }
  };
}

export const editor = new EditorState();

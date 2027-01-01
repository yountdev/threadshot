import type { Context } from "modern-screenshot";
import { tick } from "svelte";
import { SvelteMap } from "svelte/reactivity";

import type { CommentSort } from "../types/reddit";
import { account } from "./account.svelte";
import { exportFileName, type AltResult } from "./altText";
import { isTooLong, VIDEO_GIF_MAX_SECONDS, type AnimatedKind } from "./animated";
import { captureOptions } from "./capture";
import type { RedactStyle } from "./censorText";
import { downloadBlob } from "./download";
import { zipFiles } from "./zip";
import { canShareFile, canvasSafeScale, fitShareImage, isTouchDevice, shareScale } from "./exportFile";
import {
  formatCommentTimestamp,
  formatTimestamp,
  type DateFormat,
  type TimeDisplay,
  type TimeFormat,
} from "./format";
import { CARD_WIDTH, exportScale, presetById, type FrameBackground } from "./frame";
import { countShownIds, togglePick, type CountLimits, type PickNode } from "./pickComments";
import {
  DEFAULTS_KEY,
  readStoredDefaults,
  SAVED_OPTIONS,
  type SavedOption,
  takeReopenSettings,
} from "./savedOptions";
import { trackExport } from "./stats";
import type {
  ExportDelivery,
  ExportFormat,
  ExportOutcome,
  ExportReason,
  LoadSource,
} from "./statsEvent";
import { imagesLoaded } from "./imagesLoaded";
import { planSplit, showPart } from "./splitCapture";
import { partFileName, partHeightLimit } from "./splitPost";
import { isValidStyleOption, STYLE_DEFAULTS } from "./styleCode";
import {
  BUILT_IN_STYLES,
  findStyle,
  pickStyleSettings,
  savedStylePreset,
  styleChanges,
  type StylePreset,
} from "./stylePresets";
import { thumbnailFrom, thumbnailFromBlob } from "./thumbnail";
import { videoDuration } from "./videoDuration";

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

export const PREVIEW_ID = "reddit-preview";
export const PREVIEW_CONTAINER_ID = "reddit-preview-container";

const wantsThumbnail = () => {
  const user = account.user;
  return user?.historyEnabled && user.thumbnailsEnabled && user.thumbnailsAvailable;
};

const alertError = (error: unknown) => alert(error instanceof Error ? error.message : "Something went wrong");

const isCanceled = (error: unknown) =>
  error instanceof DOMException && error.name === "AbortError";

// An error the export knows the reason for, for the usage counts.
class ExportError extends Error {
  constructor(
    message: string,
    readonly reason: ExportReason
  ) {
    super(message);
  }
}

type Delivery = Exclude<ExportDelivery, "none">;
// Picks the capture scale from the preview's size and the export's own scale.
type Fit = (width: number, height: number, scale: number) => number;

// Start values come from the style defaults, which style links and the
// built-in styles also use.
const initial = <T>(key: SavedOption) => STYLE_DEFAULTS[key] as T;

// More images than this download as one ZIP.
const ZIP_FROM = 3;

// Shared editor state. The editor is a single client-only island, so one
// module-level instance is enough.
class EditorState {
  theme = $state<ScreenshotTheme>(initial("theme"));
  hideWatermark = $state<boolean>(initial("hideWatermark"));
  imageColumns = $state<number>(initial("imageColumns"));
  // Pictures are keyed by their original URL, which is unique within a post.
  hiddenMedia = $state<string[]>([]);
  mediaCrops = $state<Record<string, MediaCrop>>({});
  mediaFrames = $state<Record<string, MediaFrame>>({});
  // Extracted fallback thumbnails for videos whose preview is missing or black.
  mediaThumbnails = $state<Record<string, string>>({});
  cropping = $state<CropTarget | null>(null);
  postBody = $state<PostBodyMode>(initial("postBody"));
  // The snippet shown in the image, and the text highlighted to become it.
  bodySnippet = $state<string | null>(null);
  bodySelection = $state<string | null>(null);
  isCensorUsernames = $state<boolean>(initial("isCensorUsernames"));
  isCensorSubreddits = $state<boolean>(initial("isCensorSubreddits"));
  redactStyle = $state<RedactStyle>(initial("redactStyle"));
  hidePostTags = $state<boolean>(initial("hidePostTags"));
  hideUserFlair = $state<boolean>(initial("hideUserFlair"));
  showSubredditIcon = $state<boolean>(initial("showSubredditIcon"));
  showProfileIcons = $state<boolean>(initial("showProfileIcons"));
  // X posts look bare without pictures, so they start on there.
  showXProfileIcons = $state<boolean>(initial("showXProfileIcons"));
  // What a reply's parent and a quoted post show beside their picture.
  xInlineNames = $state<"both" | "name" | "handle">(initial("xInlineNames"));
  showParentPost = $state<boolean>(initial("showParentPost"));
  showFullText = $state<boolean>(initial("showFullText"));
  showCommunityNote = $state<boolean>(initial("showCommunityNote"));
  showQuotedPost = $state<boolean>(initial("showQuotedPost"));
  // X's own translations, shown in place of each post's text. On for every
  // new post (only when X can translate it), so it is not a saved default.
  showTranslation = $state(true);
  showTranslatedNote = $state(true);
  translationTarget = $state("en");
  readonly translations = new SvelteMap<string, string>();
  // The language each translated post was written in, as X detected it.
  readonly translatedFrom = new SvelteMap<string, string>();
  // X posts had no replies at first, so they stay off until asked for.
  showXReplies = $state<boolean>(initial("showXReplies"));
  xReplyCount = $state<number>(initial("xReplyCount"));
  xReplySort = $state<"top" | "likes" | "new">(initial("xReplySort"));
  showLogo = $state<boolean>(initial("showLogo"));
  hideBots = $state<boolean>(initial("hideBots"));
  showComments = $state<boolean>(initial("showComments"));
  topLevelComments = $state<number>(initial("topLevelComments"));
  commentReplies = $state<number>(initial("commentReplies"));
  replyDepth = $state<number>(initial("replyDepth"));
  commentSort = $state<CommentSort>(initial("commentSort"));
  // Replies kept by hand, by id, for this post only. Null while the counts decide.
  pickedIds = $state.raw<ReadonlySet<string> | null>(null);
  isChoosing = $state(false);
  // The post's replies as a tree, and what the counts show, set by the page.
  pickTree = $state.raw<PickNode<unknown>[]>([]);
  pickLimits = $state.raw<CountLimits>({ topLevel: 0, replies: 0, depth: 0 });
  showDate = $state<boolean>(initial("showDate"));
  dateFormat = $state<DateFormat>(initial("dateFormat"));
  timeDisplay = $state<TimeDisplay>(initial("timeDisplay"));
  timeFormat = $state<TimeFormat>(initial("timeFormat"));
  // A background around the card, sized for a network or an aspect ratio.
  frameEnabled = $state<boolean>(initial("frameEnabled"));
  framePreset = $state<string>(initial("framePreset"));
  frameBackground = $state<FrameBackground>(initial("frameBackground"));
  frameColor = $state<string>(initial("frameColor"));
  framePadding = $state<number>(initial("framePadding"));
  frameRadius = $state<number>(initial("frameRadius"));
  frameShadow = $state<boolean>(initial("frameShadow"));
  frameBlur = $state<number>(initial("frameBlur"));
  frameDim = $state<number>(initial("frameDim"));
  // A long post goes out as several images, split between paragraphs, so its
  // text keeps its size instead of shrinking into one tall image.
  splitText = $state<boolean>(initial("splitText"));
  // The images the post needs, measured from the preview by the page.
  splitParts = $state(1);
  isSplitting = $derived(this.splitText && this.splitParts > 1);
  // While parts are captured the preview shows one at a time, so it isn't measured.
  isCapturingParts = $state(false);
  // The tallest a part of the card can be before its frame, or a phone
  // screen, has to shrink it.
  splitLimit = $derived(
    partHeightLimit(
      CARD_WIDTH,
      this.framePadding,
      this.frameEnabled ? presetById(this.framePreset).ratio : undefined
    )
  );
  canSplit = $derived(this.postBody === "full");
  // A post with several pictures can go out as one image per picture.
  splitPhotos = $state<boolean>(initial("splitPhotos"));
  // The post's own pictures in order, not a quoted post's, set by the page.
  postMedia = $state<string[]>([]);
  // How many pictures fit in one image: X-style cards show at most 4.
  mediaCap = $state<number | null>(null);
  shownPostMedia = $derived(this.postMedia.filter((key) => !this.hiddenMedia.includes(key)));
  // While parts are captured one picture shows at a time, so the count is held.
  private capturingPhotos = $state(0);
  photoParts = $derived(this.capturingPhotos || this.shownPostMedia.length);
  // The picture being captured; the preview shows the first.
  photoPart = $state(0);
  isSplittingPhotos = $derived(this.splitPhotos && this.photoParts > 1);
  // How many images the PNG export makes.
  exportParts = $derived(
    this.isSplittingPhotos ? this.photoParts : this.isSplitting ? this.splitParts : 1
  );
  // False while the export area is set to GIF or MP4, which are never split.
  isImageFormat = $state(true);
  // The image of a split export the preview shows, picked under the preview.
  previewPart = $state(0);
  shownPart = $derived(Math.min(this.previewPart, this.exportParts - 1));
  // A captured picture is the only one left shown, so the preview's pick is skipped.
  photoOffset = $derived(this.isCapturingParts ? 0 : this.shownPart);
  photoNumber = $derived((this.isCapturingParts ? this.photoPart : this.shownPart) + 1);
  // Set by the page while the preview shows one part of the text.
  restoreSplitPreview: (() => void) | null = null;
  // More pictures than fit, so some are left out of a single image.
  isOverCap = $derived(this.mediaCap !== null && this.postMedia.length > this.mediaCap);
  isMediaCapped = $derived(this.mediaCap !== null && !this.splitPhotos);

  // Pictures left out only because they didn't fit, brought back when the
  // post goes out one picture per image.
  private cappedMedia: string[] = [];

  // Leaves out the pictures past the cap, so the picker matches the image.
  capMedia = () => {
    if (!this.isMediaCapped) {
      const capped = this.cappedMedia;
      this.cappedMedia = [];
      if (capped.length) {
        this.hiddenMedia = this.hiddenMedia.filter((key) => !capped.includes(key));
      }
    } else if (this.mediaCap !== null && this.shownPostMedia.length > this.mediaCap) {
      const extra = this.shownPostMedia.slice(this.mediaCap);
      this.cappedMedia = [...this.cappedMedia, ...extra];
      this.hiddenMedia = [...this.hiddenMedia, ...extra];
    }
  };

  showAllMedia = () => {
    this.hiddenMedia = this.hiddenMedia.filter((key) => !this.postMedia.includes(key));
  };
  isDownloading = $state(false);
  // How far an animated export has got, from 0 to 1, while one is running.
  animatedProgress = $state<number | null>(null);
  // Animated exports need an account. "unavailable" once the server says no
  // more for now, either for this account or for the whole site.
  animatedStatus = $state<AnimatedStatus>("available");
  // The finished image, shown in full when the share sheet could not open.
  exported = $state<{ files: File[]; urls: string[] } | null>(null);
  post = $state<OpenPost | null>(null);
  // Which site the card is drawn for; samples count as "sample".
  platform = $state<LoadSource>("x");
  // Alt text for the card on screen, and the start of the export's file name.
  alt = $state<AltResult | null>(null);
  // The public link just made with "Get a link", shown in its own dialog.
  shareLink = $state<{ id: string; url: string; expiresAt: number; parts: number } | null>(null);
  isSharing = $state(false);
  // The link from "Upload to photo service", kept until the next upload.
  photoLink = $state<string | null>(null);
  photoCopied = $state(false);
  isUploading = $state(false);

  constructor() {
    this.applyDefaults(readStoredDefaults());
    // A post reopened from history keeps the settings it was exported with.
    const reopened = takeReopenSettings();
    if (reopened) {
      this.applyDefaults(reopened);
    }
    // Otherwise an account's defaults win over this browser's once they arrive,
    // on the first load only, so signing in later keeps what was just set.
    // Skipped if an option was changed before the account loaded.
    const startingDefaults = JSON.stringify(this.defaultsSnapshot());
    let isFirstLoad = true;
    account.onChange((user) => {
      const isUntouched = JSON.stringify(this.defaultsSnapshot()) === startingDefaults;
      if (isFirstLoad && user?.settings && !reopened && isUntouched) {
        this.applyDefaults(user.settings);
      }
      isFirstLoad = false;
    });
  }

  private applyDefaults(saved: Record<string, unknown>) {
    const options = this as unknown as Record<SavedOption, unknown>;
    for (const key of SAVED_OPTIONS) {
      if (isValidStyleOption(key, saved[key])) {
        options[key] = saved[key];
      }
    }
  }

  // Express Mode's render page starts from a style code.
  applyOptions = (options: Record<string, unknown>) => this.applyDefaults(options);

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

  get styleSettings() {
    return pickStyleSettings(this.defaultsSnapshot());
  }

  applyStyle = (style: StylePreset) => {
    this.applyDefaults(styleChanges(style));
  };

  isMediaShown = (key: string) => !this.hiddenMedia.includes(key);

  // An animated export shows a single piece of media, so the rest are hidden.
  showOnlyMedia = (key: string, keys: string[]) => {
    this.hiddenMedia = keys.filter((other) => other !== key);
  };

  canShowMore = $derived(
    !this.isMediaCapped || this.mediaCap === null || this.shownPostMedia.length < this.mediaCap
  );

  toggleMedia = (key: string) => {
    if (this.isDownloading || (!this.isMediaShown(key) && this.postMedia.includes(key) && !this.canShowMore)) {
      return;
    }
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

  setThumbnail = (key: string, src: string | null) => {
    const rest = { ...this.mediaThumbnails };
    delete rest[key];
    this.mediaThumbnails = src ? { ...rest, [key]: src } : rest;
  };

  // A crop of the whole picture is kept, so a picture its frame would cut
  // down can be shown in full.
  setCrop = (key: string, crop: MediaCrop | null) => {
    const rest = { ...this.mediaCrops };
    delete rest[key];
    this.mediaCrops = crop ? { ...rest, [key]: crop } : rest;
  };

  timestamp = (createdUtc: number) => formatTimestamp(createdUtc, this);
  // Choosing starts from what the counts show, so nothing jumps.
  startChoosing = () => {
    this.pickedIds ??= countShownIds(this.pickTree, this.pickLimits);
    this.isChoosing = true;
  };

  togglePick = (id: string) => {
    if (this.pickedIds) {
      this.pickedIds = togglePick(this.pickTree, this.pickedIds, id);
    }
  };

  resetPicks = () => {
    this.pickedIds = null;
    this.isChoosing = false;
  };

  // The checkboxes and dropped replies must never reach an export.
  private finishChoosing = async () => {
    if (this.isChoosing) {
      this.isChoosing = false;
      await tick();
    }
  };

  commentTimestamp = (createdUtc: number, postUtc: number) =>
    formatCommentTimestamp(createdUtc, postUtc, this);

  // iOS often refuses to share once rendering has used up the tap, so if this
  // fails the image is shown with its own Share button, which is a new tap.
  // Null when the person closed the share sheet without sharing.
  private shareFiles = async (files: File[]): Promise<Delivery | null> => {
    if (canShareFile(...files)) {
      try {
        await navigator.share({ files });
        return "share";
      } catch (error) {
        if (isCanceled(error)) {
          return null;
        }
      }
    }
    this.exported = { files, urls: files.map((file) => URL.createObjectURL(file)) };
    return "share-fallback";
  };

  shareExported = async () => {
    if (!this.exported) {
      return;
    }
    try {
      await navigator.share({ files: this.exported.files });
      this.closeExported();
    } catch (error) {
      if (!isCanceled(error)) {
        alert("Sharing did not work. Press and hold the image to save it.");
      }
    }
  };

  closeExported = () => {
    if (this.exported) {
      this.exported.urls.forEach((url) => URL.revokeObjectURL(url));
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

  // Parts of a split post go out together, numbered.
  private deliver = async (
    blobs: Blob[],
    extension: "png" | AnimatedKind,
    share = isTouchDevice()
  ): Promise<Delivery | null> => {
    const base = exportFileName(this.alt?.slug ?? "", extension);
    const names = blobs.map((_, index) => (blobs.length > 1 ? partFileName(base, index) : base));
    const delivery = share
      ? await this.shareFiles(
          blobs.map((blob, index) => new File([blob], names[index], { type: blob.type }))
        )
      : await this.saveFiles(blobs, names);
    const [blob] = blobs;
    if (delivery && this.post) {
      // A still of the card is taken now, before the preview can change while
      // the export is being recorded.
      const thumbnail = wantsThumbnail() ? this.makeThumbnail(blob, extension) : null;
      thumbnail?.catch(() => {});
      account.recordExport(
        { ...this.post, kind: extension, settings: this.defaultsSnapshot() },
        thumbnail ? () => thumbnail : undefined
      );
    }
    return delivery;
  };

  // Only fixed words leave the page: never the post, its link or the account.
  private track = (
    format: ExportFormat,
    started: number,
    outcome: ExportOutcome,
    reason: ExportReason,
    delivery: ExportDelivery
  ) => {
    try {
      const current = this.styleSettings;
      const saved = (account.styles ?? []).map((style) =>
        savedStylePreset(style.id, style.name, style.settings)
      );
      const style =
        findStyle(current, BUILT_IN_STYLES)?.id ?? (findStyle(current, saved) ? "saved" : "custom");
      trackExport({
        format,
        source: this.post ? this.platform : "sample",
        outcome,
        reason,
        delivery,
        style,
        frame: this.frameEnabled ? this.framePreset : "off",
        signedIn: account.isSignedIn,
        device: isTouchDevice() ? "touch" : "desktop",
        seconds: (performance.now() - started) / 1000,
      });
    } catch {
      // Counting never gets in the way of an export.
    }
  };

  private trackResult = (format: ExportFormat, started: number, delivery: Delivery | null) =>
    this.track(format, started, delivery ? "ok" : "cancelled", "none", delivery ?? "none");

  private trackError = (format: ExportFormat, started: number, error: unknown) =>
    this.track(format, started, "error", error instanceof ExportError ? error.reason : "render", "none");

  // A PNG shrinks itself; GIFs and videos use a small still of the card.
  private makeThumbnail = async (
    blob: Blob,
    extension: "png" | AnimatedKind
  ): Promise<Blob | null> => {
    if (extension === "png") {
      return thumbnailFromBlob(blob);
    }
    const node = this.findPreview();
    const { domToCanvas } = await import("modern-screenshot");
    return thumbnailFrom(await domToCanvas(node, captureOptions(node, 240 / node.offsetWidth)));
  };

  // Browsers can drop downloads started in the same instant, so they're spaced.
  // Past a few, they ask before letting a site save more, or quietly stop,
  // so a longer set comes as one ZIP.
  private saveFiles = async (blobs: Blob[], names: string[]) => {
    if (blobs.length > ZIP_FROM) {
      const entries = await Promise.all(
        blobs.map(async (blob, index) => ({ name: names[index], data: new Uint8Array(await blob.arrayBuffer()) }))
      );
      const zipName = names[0].replace(/-1\.[^.]+$/, ".zip");
      downloadBlob(new Blob([zipFiles(entries)], { type: "application/zip" }), zipName);
      return "download" as const;
    }
    for (const [index, blob] of blobs.entries()) {
      if (index) {
        await new Promise((resolve) => setTimeout(resolve, 400));
      }
      downloadBlob(blob, names[index]);
    }
    return "download" as const;
  };

  // Waits for webfonts and preview images (including tracked video frame swaps).
  private ensureReady = async (node: HTMLElement) => {
    await document.fonts.ready;
    await imagesLoaded(node);
  };

  // A frame asks for its network's width in pixels.
  private capturePng = async (fit?: Fit, context?: Context<HTMLElement>) => {
    const node = this.findPreview();
    await this.ensureReady(node);
    const width = node.offsetWidth;
    const height = node.offsetHeight;
    const baseScale = canvasSafeScale(
      width,
      height,
      exportScale(width, Number(node.dataset.exportWidth) || undefined)
    );
    const scale = fit ? fit(width, height, baseScale) : baseScale;
    const { domToBlob } = await import("modern-screenshot");
    if (context) {
      context.node = node;
      context.width = width;
      context.height = height;
      context.scale = scale;
      context.dpi = scale === 1 ? null : 96 * scale;
      context.backgroundColor = getComputedStyle(node).backgroundColor;
      return domToBlob(context);
    }
    return domToBlob(node, captureOptions(node, scale));
  };

  renderPng = () => this.capturePng();

  // Puts the whole post back in the preview before it's captured.
  private holdPreview = async () => {
    this.isCapturingParts = true;
    this.restoreSplitPreview?.();
    await this.settle();
  };

  // The photo service takes one image of the whole post.
  private captureWhole = async () => {
    try {
      await this.holdPreview();
      return await this.capturePng();
    } finally {
      this.isCapturingParts = false;
    }
  };

  // Layout, and the frame sized from it, settle before each part is captured.
  private settle = async () => {
    await tick();
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    await tick();
  };

  // Each picture gets an image of its own, with the rest of the post around it.
  private capturePhotoParts = async (fit?: Fit): Promise<Blob[]> => {
    const node = this.findPreview();
    const keys = this.shownPostMedia;
    const hidden = this.hiddenMedia;
    const blobs: Blob[] = [];
    this.capturingPhotos = keys.length;
    await this.holdPreview();
    let context: Context<HTMLElement> | null = null;
    let screenshot: typeof import("modern-screenshot") | null = null;
    try {
      screenshot = await import("modern-screenshot");
      context = await screenshot.createContext(node, captureOptions(node, 1));
      for (const [index, key] of keys.entries()) {
        this.hiddenMedia = [...hidden, ...keys.filter((other) => other !== key)];
        this.photoPart = index;
        await this.settle();
        blobs.push(await this.capturePng(fit, context));
      }
    } finally {
      if (context && screenshot) {
        screenshot.destroyContext(context);
      }
      this.hiddenMedia = hidden;
      this.photoPart = 0;
      await this.settle();
      this.isCapturingParts = false;
      this.capturingPhotos = 0;
    }
    return blobs;
  };

  private captureParts = async (fit?: Fit): Promise<Blob[]> => {
    if (this.isSplittingPhotos) {
      return this.capturePhotoParts(fit);
    }
    const node = this.findPreview();
    await this.holdPreview();
    const blobs: Blob[] = [];
    let context: Context<HTMLElement> | null = null;
    let screenshot: typeof import("modern-screenshot") | null = null;
    try {
      // Planned again from the preview as it is now, in case it changed since.
      const plan = this.splitText && this.canSplit ? planSplit(node, this.splitLimit) : null;
      if (!plan) {
        return [await this.capturePng(fit)];
      }
      screenshot = await import("modern-screenshot");
      context = await screenshot.createContext(node, captureOptions(node, 1));
      for (const index of plan.groups.keys()) {
        const restore = showPart(node, plan, index);
        try {
          await this.settle();
          blobs.push(await this.capturePng(fit, context));
        } finally {
          restore();
        }
      }
    } finally {
      if (context && screenshot) {
        screenshot.destroyContext(context);
      }
      await this.settle();
      this.isCapturingParts = false;
    }
    return blobs;
  };

  download = async (share?: boolean) => {
    if (this.isDownloading) {
      return;
    }
    await this.finishChoosing();
    this.isDownloading = true;
    const started = performance.now();
    try {
      const blobs = await this.captureParts();
      this.trackResult("png", started, await this.deliver(blobs, "png", share));
    } catch (error) {
      this.trackError("png", started, error);
      alertError(error);
    } finally {
      this.isDownloading = false;
    }
  };

  // Uploads the images, split like the download, and makes a public page
  // for them, recorded in history like a download.
  getLink = async () => {
    if (!account.isSignedIn) {
      account.openSheet("Public links need an account. It's free.");
      return;
    }
    if (!this.post || !this.alt) {
      return;
    }
    await this.finishChoosing();
    this.isSharing = true;
    try {
      const post = this.post;
      const altText = this.alt.text;
      const images: Blob[] = [];
      for (const blob of await this.captureParts(shareScale)) {
        images.push(await fitShareImage(blob));
      }
      const exportId = await account.recordExport(
        { ...post, kind: "png", settings: this.defaultsSnapshot() },
        wantsThumbnail() ? () => thumbnailFromBlob(images[0]) : undefined
      );
      this.shareLink = await account.createShare({ ...post, altText, exportId }, images);
    } catch (error) {
      alertError(error);
    } finally {
      this.isSharing = false;
    }
  };

  uploadToPhotoService = async () => {
    if (!this.post) {
      return;
    }
    await this.finishChoosing();
    this.isUploading = true;
    this.photoLink = null;
    this.photoCopied = false;
    try {
      this.photoLink = await account.uploadToPhotoService(await this.captureWhole());
      this.photoCopied = await this.copyPhotoLink();
    } catch (error) {
      alertError(error);
    } finally {
      this.isUploading = false;
    }
  };

  copyPhotoLink = async () => {
    try {
      await navigator.clipboard.writeText(this.photoLink ?? "");
      return true;
    } catch {
      return false;
    }
  };

  closeShareLink = () => {
    this.shareLink = null;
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
      throw new ExportError(
        "Couldn't read this video's length, so it can't be saved as a GIF. Try MP4 instead.",
        "video-length"
      );
    }
    if (isTooLong("gif", seconds, true)) {
      throw new ExportError(`Only videos up to ${VIDEO_GIF_MAX_SECONDS} seconds can be saved as a GIF.`, "video-length");
    }
  };

  private rejectAnimated = (
    format: ExportFormat,
    started: number,
    status: Exclude<AnimatedStatus, "available">
  ) => {
    this.track(format, started, "error", status === "signin" ? "signin" : "limit", "none");
    this.animatedStatus = status;
    if (status === "signin") {
      account.openSheet("GIF and MP4 exports need an account. It's free.");
    }
    if (status === "unavailable") {
      // A per-minute limit passes; the daily caps keep it off.
      setTimeout(this.checkAnimated, 60_000);
    }
  };

  // The card with its GIFs and videos playing. The encoders are large, so
  // they load only when asked for.
  downloadAnimated = async (kind: AnimatedKind, fromVideo = false) => {
    if (this.isDownloading) {
      return;
    }
    await this.finishChoosing();
    this.isDownloading = true;
    this.animatedProgress = 0;
    const started = performance.now();
    const format: ExportFormat = kind === "gif" && fromVideo ? "gif-video" : kind;
    try {
      if (fromVideo) {
        await this.checkVideoGifLength();
      }
      const preflightStatus = await this.askAnimated("GET");
      if (preflightStatus !== "available") {
        this.rejectAnimated(format, started, preflightStatus);
        return;
      }
      const node = this.findPreview();
      const { prepareAnimatedExport } = await import("./animatedExport");
      const prepared = await prepareAnimatedExport(
        node,
        kind,
        this.mediaCrops,
        fromVideo,
        account.user?.longVideos ?? false
      );
      try {
        const status = await this.askAnimated("POST");
        if (status !== "available") {
          this.rejectAnimated(format, started, status);
          return;
        }
        const blob = await prepared.encode((fraction) => {
          this.animatedProgress = fraction;
        });
        this.trackResult(format, started, await this.deliver([blob], kind));
      } finally {
        prepared.dispose();
      }
    } catch (error) {
      this.trackError(format, started, error);
      alertError(error);
    } finally {
      this.isDownloading = false;
      this.animatedProgress = null;
    }
  };
}

export const editor = new EditorState();

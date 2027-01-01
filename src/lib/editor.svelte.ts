import { tick } from "svelte";
import { SvelteMap } from "svelte/reactivity";

import type { CommentSort } from "../types/reddit";
import { account } from "./account.svelte";
import type { AltResult } from "./altText";
import type { AnimatedKind } from "./animated";
import { captureOptions, resolveFontCssText, withCaptureSession, type CaptureSession } from "./capture";
import type { RedactStyle } from "./censorText";
import { downloadBlob } from "./download";
import {
  EditorCore,
  initialStyleOption,
  PREVIEW_ID,
  type AnimatedStatus,
  type CropTarget,
  type Fit,
  type MediaCrop,
  type MediaFrame,
  type OpenPost,
  type PostBodyMode,
  type ScreenshotTheme,
} from "./editorCore";
import { canvasSafeScale, canShareFile, fitShareImage, isTouchDevice } from "./exportFile";
import type { DateFormat, TimeDisplay, TimeFormat } from "./format";
import { CARD_WIDTH, exportScale, presetById, type FrameBackground } from "./frame";
import { imagesLoaded } from "./imagesLoaded";
import type { CountLimits, PickNode } from "./pickComments";
import { DEFAULTS_KEY, readStoredDefaults, takeReopenSettings } from "./savedOptions";
import { planSplit, showPart } from "./splitCapture";
import { partHeightLimit } from "./splitPost";
import { trackExport } from "./stats";
import type { LoadSource } from "./statsEvent";
import type { StylePreset } from "./stylePresets";
import { thumbnailFrom, thumbnailFromBlob } from "./thumbnail";
import { videoDuration } from "./videoDuration";

export {
  PREVIEW_ID,
  type AnimatedStatus,
  type CropTarget,
  type MediaCrop,
  type MediaFrame,
  type OpenPost,
  type PostBodyMode,
  type ScreenshotTheme,
};

const findPreview = () => {
  const node = document.getElementById(PREVIEW_ID);
  if (!node) {
    throw new Error("Can't find the preview to generate an image from.");
  }
  return node;
};

// A frame asks for its network's width in pixels.
const waitForPreview = async (node: HTMLElement) => {
  await document.fonts.ready;
  await imagesLoaded(node);
};

const capturePng = async (node: HTMLElement, fit?: Fit, session?: CaptureSession) => {
  await waitForPreview(node);
  const width = node.offsetWidth;
  const height = node.offsetHeight;
  const baseScale = canvasSafeScale(width, height, exportScale(width, Number(node.dataset.exportWidth) || undefined));
  const scale = fit ? fit(width, height, baseScale) : baseScale;
  if (session) {
    return session.toBlob(node, { scale });
  }
  const { domToBlob } = await import("modern-screenshot");
  const fontCssText = await resolveFontCssText(node);
  return domToBlob(node, captureOptions(node, scale, undefined, fontCssText));
};

// Layout, and the frame sized from it, settle before each part is captured.
const settle = async () => {
  await tick();
  await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  await tick();
};

// Shared editor state. The editor is a single client-only island, so one
// module-level instance is enough.
export const PREVIEW_CONTAINER_ID = "reddit-preview-container";

class EditorState {
  theme = $state<ScreenshotTheme>(initialStyleOption("theme"));
  hideWatermark = $state<boolean>(initialStyleOption("hideWatermark"));
  imageColumns = $state<number>(initialStyleOption("imageColumns"));
  // Pictures are keyed by their original URL, which is unique within a post.
  hiddenMedia = $state<string[]>([]);
  mediaCrops = $state<Record<string, MediaCrop>>({});
  mediaThumbnails = $state<Record<string, string>>({});
  mediaFrames = $state<Record<string, MediaFrame>>({});
  cropping = $state<CropTarget | null>(null);
  postBody = $state<PostBodyMode>(initialStyleOption("postBody"));
  // The snippet shown in the image, and the text highlighted to become it.
  bodySnippet = $state<string | null>(null);
  bodySelection = $state<string | null>(null);
  isCensorUsernames = $state<boolean>(initialStyleOption("isCensorUsernames"));
  isCensorSubreddits = $state<boolean>(initialStyleOption("isCensorSubreddits"));
  redactStyle = $state<RedactStyle>(initialStyleOption("redactStyle"));
  hidePostTags = $state<boolean>(initialStyleOption("hidePostTags"));
  hideUserFlair = $state<boolean>(initialStyleOption("hideUserFlair"));
  showSubredditIcon = $state<boolean>(initialStyleOption("showSubredditIcon"));
  showProfileIcons = $state<boolean>(initialStyleOption("showProfileIcons"));
  // X posts look bare without pictures, so they start on there.
  showXProfileIcons = $state<boolean>(initialStyleOption("showXProfileIcons"));
  // What a reply's parent and a quoted post show beside their picture.
  xInlineNames = $state<"both" | "name" | "handle">(initialStyleOption("xInlineNames"));
  showParentPost = $state<boolean>(initialStyleOption("showParentPost"));
  showFullText = $state<boolean>(initialStyleOption("showFullText"));
  showCommunityNote = $state<boolean>(initialStyleOption("showCommunityNote"));
  showQuotedPost = $state<boolean>(initialStyleOption("showQuotedPost"));
  // X's own translations, shown in place of each post's text. On for every
  // new post (only when X can translate it), so it is not a saved default.
  translationTarget = $state("en");
  showTranslation = $state(true);
  showTranslatedNote = $state(true);
  readonly translations = new SvelteMap<string, string>();
  // The language each translated post was written in, as X detected it.
  readonly translatedFrom = new SvelteMap<string, string>();
  // X posts had no replies at first, so they stay off until asked for.
  showXReplies = $state<boolean>(initialStyleOption("showXReplies"));
  xReplyCount = $state<number>(initialStyleOption("xReplyCount"));
  xReplySort = $state<"top" | "likes" | "new">(initialStyleOption("xReplySort"));
  showLogo = $state<boolean>(initialStyleOption("showLogo"));
  hideBots = $state<boolean>(initialStyleOption("hideBots"));
  showComments = $state<boolean>(initialStyleOption("showComments"));
  topLevelComments = $state<number>(initialStyleOption("topLevelComments"));
  commentReplies = $state<number>(initialStyleOption("commentReplies"));
  replyDepth = $state<number>(initialStyleOption("replyDepth"));
  commentSort = $state<CommentSort>(initialStyleOption("commentSort"));
  // Replies kept by hand, by id, for this post only. Null while the counts decide.
  pickedIds = $state.raw<ReadonlySet<string> | null>(null);
  isChoosing = $state(false);
  // The post's replies as a tree, and what the counts show, set by the page.
  pickTree = $state.raw<PickNode<unknown>[]>([]);
  pickLimits = $state.raw<CountLimits>({ topLevel: 0, replies: 0, depth: 0 });
  showDate = $state<boolean>(initialStyleOption("showDate"));
  dateFormat = $state<DateFormat>(initialStyleOption("dateFormat"));
  timeDisplay = $state<TimeDisplay>(initialStyleOption("timeDisplay"));
  timeFormat = $state<TimeFormat>(initialStyleOption("timeFormat"));
  // A background around the card, sized for a network or an aspect ratio.
  frameEnabled = $state<boolean>(initialStyleOption("frameEnabled"));
  framePreset = $state<string>(initialStyleOption("framePreset"));
  frameBackground = $state<FrameBackground>(initialStyleOption("frameBackground"));
  frameColor = $state<string>(initialStyleOption("frameColor"));
  framePadding = $state<number>(initialStyleOption("framePadding"));
  frameRadius = $state<number>(initialStyleOption("frameRadius"));
  frameShadow = $state<boolean>(initialStyleOption("frameShadow"));
  frameBlur = $state<number>(initialStyleOption("frameBlur"));
  frameDim = $state<number>(initialStyleOption("frameDim"));
  // A long post goes out as several images, split between paragraphs, so its
  // text keeps its size instead of shrinking into one tall image.
  splitText = $state<boolean>(initialStyleOption("splitText"));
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
  splitPhotos = $state<boolean>(initialStyleOption("splitPhotos"));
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
  canShowMore = $derived(
    !this.isMediaCapped || this.mediaCap === null || this.shownPostMedia.length < this.mediaCap
  );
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
  isExporting = $derived(this.isDownloading || this.isSharing || this.isUploading);

  #core: EditorCore;

  constructor() {
    this.#core = new EditorCore(this, {
      account,
      setCapturingPhotos: (count) => {
        this.capturingPhotos = count;
      },
      readStoredDefaults,
      takeReopenSettings,
      saveLocalDefaults: (options) => {
        try {
          localStorage.setItem(DEFAULTS_KEY, JSON.stringify(options));
          return true;
        } catch {
          return false;
        }
      },
      tick,
      settle,
      delay: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
      schedule: (fn, ms) => setTimeout(fn, ms),
      now: () => performance.now(),
      fetch: (...args) => fetch(...args),
      alert: (message) => alert(message),
      isTouchDevice,
      canShareFile,
      shareFiles: (files) => navigator.share({ files }),
      createObjectURL: (blob) => URL.createObjectURL(blob),
      revokeObjectURL: (url) => URL.revokeObjectURL(url),
      writeClipboardText: (text) => navigator.clipboard.writeText(text),
      downloadBlob,
      findPreview,
      capturePng,
      waitForPreview,
      withCaptureSession,
      planSplit,
      showPart,
      fitShareImage,
      makeThumbnail: async (blob, extension, getPreview) => {
        if (extension === "png") {
          return thumbnailFromBlob(blob);
        }
        const node = getPreview();
        await waitForPreview(node);
        const { domToCanvas } = await import("modern-screenshot");
        const css = await resolveFontCssText(node);
        return thumbnailFrom(await domToCanvas(node, captureOptions(node, 240 / node.offsetWidth, undefined, css)));
      },
      thumbnailFromBlob,
      videoDuration,
      prepareAnimatedExport: async (node, kind, crops, fromVideo, longVideos) => {
        const { prepareAnimatedExport } = await import("./animatedExport");
        return prepareAnimatedExport(node, kind, crops, fromVideo, longVideos);
      },
      trackExport,
    });
  }

  capMedia = () => this.#core.capMedia();
  showAllMedia = () => this.#core.showAllMedia();
  applyOptions = (options: Record<string, unknown>) => this.#core.applyOptions(options);
  defaultsSnapshot = () => this.#core.defaultsSnapshot();
  saveDefaults = () => this.#core.saveDefaults();

  get styleSettings() {
    return this.#core.styleSettings;
  }

  applyStyle = (style: StylePreset) => this.#core.applyStyle(style);
  isMediaShown = (key: string) => this.#core.isMediaShown(key);
  showOnlyMedia = (key: string, keys: string[]) => this.#core.showOnlyMedia(key, keys);
  toggleMedia = (key: string) => this.#core.toggleMedia(key);
  openCrop = (key: string, src: string, video?: string) => this.#core.openCrop(key, src, video);
  setThumbnail = (key: string, src: string | null) => this.#core.setThumbnail(key, src);
  setFrame = (key: string, frame: MediaFrame | null) => this.#core.setFrame(key, frame);
  setCrop = (key: string, crop: MediaCrop | null) => this.#core.setCrop(key, crop);
  timestamp = (createdUtc: number) => this.#core.timestamp(createdUtc);
  startChoosing = () => this.#core.startChoosing();
  togglePick = (id: string) => this.#core.togglePick(id);
  resetPicks = () => this.#core.resetPicks();
  commentTimestamp = (createdUtc: number, postUtc: number) =>
    this.#core.commentTimestamp(createdUtc, postUtc);
  shareExported = () => this.#core.shareExported();
  closeExported = () => this.#core.closeExported();
  renderPng = () => this.#core.renderPng();
  download = (share?: boolean) => this.#core.download(share);
  getLink = () => this.#core.getLink();
  uploadToPhotoService = () => this.#core.uploadToPhotoService();
  copyPhotoLink = () => this.#core.copyPhotoLink();
  closeShareLink = () => this.#core.closeShareLink();
  checkAnimated = () => this.#core.checkAnimated();
  downloadAnimated = (kind: AnimatedKind, fromVideo = false) =>
    this.#core.downloadAnimated(kind, fromVideo);
}

export const editor = new EditorState();

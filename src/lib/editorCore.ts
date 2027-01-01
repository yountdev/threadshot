import type { CaptureSession } from "./capture";
import type { PreparedAnimatedExport } from "./animatedExport";
import type { CommentSort } from "../types/reddit";
import type { AccountUser, ExportRecord, NewShare, SavedStyle } from "./accountCore";
import { exportFileName, type AltResult } from "./altText.ts";
import { isTooLong, VIDEO_GIF_MAX_SECONDS, type AnimatedKind } from "./animated.ts";
import type { RedactStyle } from "./censorText";
import { shareScale } from "./exportFile.ts";
import {
  formatCommentTimestamp,
  formatTimestamp,
  type DateFormat,
  type TimeDisplay,
  type TimeFormat,
} from "./format.ts";
import { CARD_WIDTH, presetById, type FrameBackground } from "./frame.ts";
import { countShownIds, togglePick, type CountLimits, type PickNode } from "./pickComments.ts";
import { SAVED_OPTIONS, type SavedOption } from "./savedOptions.ts";
import type { SplitPlan } from "./splitCapture";
import { partFileName, partHeightLimit } from "./splitPost.ts";
import type {
  ExportDelivery,
  ExportEvent,
  ExportFormat,
  ExportOutcome,
  ExportReason,
  LoadSource,
} from "./statsEvent";
import { isValidStyleOption, STYLE_DEFAULTS } from "./styleCode.ts";
import {
  BUILT_IN_STYLES,
  findStyle,
  pickStyleSettings,
  savedStylePreset,
  styleChanges,
  type StylePreset,
} from "./stylePresets.ts";
import { zipFiles } from "./zip.ts";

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

const isCanceled = (error: unknown) =>
  error instanceof DOMException && error.name === "AbortError";

// An error the export knows the reason for, for the usage counts.
export class ExportError extends Error {
  readonly reason: ExportReason;

  constructor(message: string, reason: ExportReason) {
    super(message);
    this.reason = reason;
  }
}

export type Delivery = Exclude<ExportDelivery, "none">;
// Picks the capture scale from the preview's size and the export's own scale.
export type Fit = (width: number, height: number, scale: number) => number;

// Start values come from the style defaults, which style links and the
// built-in styles also use.
export const initialStyleOption = <T>(key: SavedOption) => STYLE_DEFAULTS[key] as T;

// More images than this download as one ZIP.
const ZIP_FROM = 3;

export interface EditorStateData {
  theme: ScreenshotTheme;
  hideWatermark: boolean;
  imageColumns: number;
  hiddenMedia: string[];
  mediaCrops: Record<string, MediaCrop>;
  mediaThumbnails: Record<string, string>;
  mediaFrames: Record<string, MediaFrame>;
  cropping: CropTarget | null;
  postBody: PostBodyMode;
  bodySnippet: string | null;
  bodySelection: string | null;
  isCensorUsernames: boolean;
  isCensorSubreddits: boolean;
  redactStyle: RedactStyle;
  hidePostTags: boolean;
  hideUserFlair: boolean;
  showSubredditIcon: boolean;
  showProfileIcons: boolean;
  showXProfileIcons: boolean;
  xInlineNames: "both" | "name" | "handle";
  showParentPost: boolean;
  showFullText: boolean;
  showCommunityNote: boolean;
  showQuotedPost: boolean;
  translationTarget: string;
  showTranslation: boolean;
  showTranslatedNote: boolean;
  showXReplies: boolean;
  xReplyCount: number;
  xReplySort: "top" | "likes" | "new";
  showLogo: boolean;
  hideBots: boolean;
  showComments: boolean;
  topLevelComments: number;
  commentReplies: number;
  replyDepth: number;
  commentSort: CommentSort;
  pickedIds: ReadonlySet<string> | null;
  isChoosing: boolean;
  pickTree: PickNode<unknown>[];
  pickLimits: CountLimits;
  showDate: boolean;
  dateFormat: DateFormat;
  timeDisplay: TimeDisplay;
  timeFormat: TimeFormat;
  frameEnabled: boolean;
  framePreset: string;
  frameBackground: FrameBackground;
  frameColor: string;
  framePadding: number;
  frameRadius: number;
  frameShadow: boolean;
  frameBlur: number;
  frameDim: number;
  splitText: boolean;
  splitParts: number;
  readonly isSplitting: boolean;
  isCapturingParts: boolean;
  readonly splitLimit: number;
  readonly canSplit: boolean;
  splitPhotos: boolean;
  postMedia: string[];
  mediaCap: number | null;
  readonly shownPostMedia: string[];
  readonly photoParts: number;
  photoPart: number;
  readonly isSplittingPhotos: boolean;
  readonly exportParts: number;
  isImageFormat: boolean;
  previewPart: number;
  readonly shownPart: number;
  readonly photoOffset: number;
  readonly photoNumber: number;
  restoreSplitPreview: (() => void) | null;
  readonly isOverCap: boolean;
  readonly isMediaCapped: boolean;
  readonly canShowMore: boolean;
  isDownloading: boolean;
  animatedProgress: number | null;
  animatedStatus: AnimatedStatus;
  exported: { files: File[]; urls: string[] } | null;
  post: OpenPost | null;
  platform: LoadSource;
  alt: AltResult | null;
  shareLink: { id: string; url: string; expiresAt: number; parts: number } | null;
  isSharing: boolean;
  photoLink: string | null;
  photoCopied: boolean;
  isUploading: boolean;
  readonly isExporting: boolean;
}

export interface PlainEditorState extends EditorStateData {
  capturingPhotos: number;
}

export const createEditorState = (): PlainEditorState => {
  const state: PlainEditorState = {
    theme: initialStyleOption("theme"),
    hideWatermark: initialStyleOption("hideWatermark"),
    imageColumns: initialStyleOption("imageColumns"),
    hiddenMedia: [],
    mediaCrops: {},
    mediaThumbnails: {},
    mediaFrames: {},
    cropping: null,
    postBody: initialStyleOption("postBody"),
    bodySnippet: null,
    bodySelection: null,
    isCensorUsernames: initialStyleOption("isCensorUsernames"),
    isCensorSubreddits: initialStyleOption("isCensorSubreddits"),
    redactStyle: initialStyleOption("redactStyle"),
    hidePostTags: initialStyleOption("hidePostTags"),
    hideUserFlair: initialStyleOption("hideUserFlair"),
    showSubredditIcon: initialStyleOption("showSubredditIcon"),
    showProfileIcons: initialStyleOption("showProfileIcons"),
    showXProfileIcons: initialStyleOption("showXProfileIcons"),
    xInlineNames: initialStyleOption("xInlineNames"),
    showParentPost: initialStyleOption("showParentPost"),
    showFullText: initialStyleOption("showFullText"),
    showCommunityNote: initialStyleOption("showCommunityNote"),
    showQuotedPost: initialStyleOption("showQuotedPost"),
    translationTarget: "en",
    showTranslation: true,
    showTranslatedNote: true,
    showXReplies: initialStyleOption("showXReplies"),
    xReplyCount: initialStyleOption("xReplyCount"),
    xReplySort: initialStyleOption("xReplySort"),
    showLogo: initialStyleOption("showLogo"),
    hideBots: initialStyleOption("hideBots"),
    showComments: initialStyleOption("showComments"),
    topLevelComments: initialStyleOption("topLevelComments"),
    commentReplies: initialStyleOption("commentReplies"),
    replyDepth: initialStyleOption("replyDepth"),
    commentSort: initialStyleOption("commentSort"),
    pickedIds: null,
    isChoosing: false,
    pickTree: [],
    pickLimits: { topLevel: 0, replies: 0, depth: 0 },
    showDate: initialStyleOption("showDate"),
    dateFormat: initialStyleOption("dateFormat"),
    timeDisplay: initialStyleOption("timeDisplay"),
    timeFormat: initialStyleOption("timeFormat"),
    frameEnabled: initialStyleOption("frameEnabled"),
    framePreset: initialStyleOption("framePreset"),
    frameBackground: initialStyleOption("frameBackground"),
    frameColor: initialStyleOption("frameColor"),
    framePadding: initialStyleOption("framePadding"),
    frameRadius: initialStyleOption("frameRadius"),
    frameShadow: initialStyleOption("frameShadow"),
    frameBlur: initialStyleOption("frameBlur"),
    frameDim: initialStyleOption("frameDim"),
    splitText: initialStyleOption("splitText"),
    splitParts: 1,
    get isSplitting() {
      return state.splitText && state.splitParts > 1;
    },
    isCapturingParts: false,
    get splitLimit() {
      return partHeightLimit(
        CARD_WIDTH,
        state.framePadding,
        state.frameEnabled ? presetById(state.framePreset).ratio : undefined
      );
    },
    get canSplit() {
      return state.postBody === "full";
    },
    splitPhotos: initialStyleOption("splitPhotos"),
    postMedia: [],
    mediaCap: null,
    get shownPostMedia() {
      return state.postMedia.filter((key) => !state.hiddenMedia.includes(key));
    },
    capturingPhotos: 0,
    get photoParts() {
      return state.capturingPhotos || state.shownPostMedia.length;
    },
    photoPart: 0,
    get isSplittingPhotos() {
      return state.splitPhotos && state.photoParts > 1;
    },
    get exportParts() {
      return state.isSplittingPhotos ? state.photoParts : state.isSplitting ? state.splitParts : 1;
    },
    isImageFormat: true,
    previewPart: 0,
    get shownPart() {
      return Math.min(state.previewPart, state.exportParts - 1);
    },
    get photoOffset() {
      return state.isCapturingParts ? 0 : state.shownPart;
    },
    get photoNumber() {
      return (state.isCapturingParts ? state.photoPart : state.shownPart) + 1;
    },
    restoreSplitPreview: null,
    get isOverCap() {
      return state.mediaCap !== null && state.postMedia.length > state.mediaCap;
    },
    get isMediaCapped() {
      return state.mediaCap !== null && !state.splitPhotos;
    },
    get canShowMore() {
      return !state.isMediaCapped || state.mediaCap === null || state.shownPostMedia.length < state.mediaCap;
    },
    isDownloading: false,
    animatedProgress: null,
    animatedStatus: "available",
    exported: null,
    post: null,
    platform: "x",
    alt: null,
    shareLink: null,
    isSharing: false,
    photoLink: null,
    photoCopied: false,
    isUploading: false,
    get isExporting() {
      return state.isDownloading || state.isSharing || state.isUploading;
    },
  };
  return state;
};

export interface EditorAccountAdapter {
  readonly isSignedIn: boolean;
  readonly user: AccountUser | null;
  readonly styles: SavedStyle[] | null;
  onChange: (listener: (user: AccountUser | null) => void) => () => void;
  openSheet: (reason?: string) => void;
  saveSettings: (settings: Record<string, unknown>) => Promise<boolean>;
  recordExport: (
    record: ExportRecord,
    makeThumbnail?: () => Promise<Blob | null>
  ) => Promise<string | null>;
  createShare: (
    share: NewShare,
    images: Blob[]
  ) => Promise<{ id: string; url: string; expiresAt: number; parts: number }>;
  uploadToPhotoService: (image: Blob) => Promise<string>;
}

export interface EditorAdapter {
  account: EditorAccountAdapter;
  setCapturingPhotos: (count: number) => void;
  readStoredDefaults: () => Record<string, unknown>;
  takeReopenSettings: () => Record<string, unknown> | null;
  saveLocalDefaults: (options: Record<string, unknown>) => boolean;
  tick: () => Promise<void>;
  settle: () => Promise<void>;
  delay: (ms: number) => Promise<void>;
  schedule: (fn: () => void, ms: number) => unknown;
  now: () => number;
  fetch: typeof fetch;
  alert: (message: string) => void;
  isTouchDevice: () => boolean;
  canShareFile: (...files: File[]) => boolean;
  shareFiles: (files: File[]) => Promise<void>;
  createObjectURL: (blob: Blob) => string;
  revokeObjectURL: (url: string) => void;
  writeClipboardText: (text: string) => Promise<void>;
  downloadBlob: (blob: Blob, filename: string) => void;
  findPreview: () => HTMLElement;
  capturePng: (node: HTMLElement, fit?: Fit, session?: CaptureSession) => Promise<Blob>;
  waitForPreview: (node: HTMLElement) => Promise<void>;
  withCaptureSession: (run: (session: CaptureSession) => Promise<void>) => Promise<void>;
  planSplit: (root: HTMLElement, limit: number) => SplitPlan | null;
  showPart: (root: HTMLElement, plan: SplitPlan, index: number) => () => void;
  fitShareImage: (blob: Blob) => Promise<Blob>;
  makeThumbnail: (
    blob: Blob,
    extension: "png" | AnimatedKind,
    findPreview: () => HTMLElement
  ) => Promise<Blob | null>;
  thumbnailFromBlob: (blob: Blob) => Promise<Blob | null>;
  videoDuration: (url: string) => Promise<number | null>;
  prepareAnimatedExport: (
    node: HTMLElement,
    kind: AnimatedKind,
    crops: Record<string, MediaCrop>,
    fromVideo: boolean,
    longVideos: boolean
  ) => Promise<PreparedAnimatedExport>;
  trackExport: (event: ExportEvent) => void;
}

export class EditorCore {
  private state: EditorStateData;
  private adapter: EditorAdapter;
  // Pictures left out only because they didn't fit, brought back when the
  // post goes out one picture per image.
  private cappedMedia: string[] = [];

  constructor(state: EditorStateData, adapter: EditorAdapter) {
    this.state = state;
    this.adapter = adapter;

    this.applyDefaults(this.adapter.readStoredDefaults());
    // A post reopened from history keeps the settings it was exported with.
    const reopened = this.adapter.takeReopenSettings();
    if (reopened) {
      this.applyDefaults(reopened);
    }
    // Otherwise an account's defaults win over this browser's once they arrive,
    // on the first load only, so signing in later keeps what was just set.
    // Skipped if an option was changed before the account loaded.
    const startingDefaults = JSON.stringify(this.defaultsSnapshot());
    let isFirstLoad = true;
    this.adapter.account.onChange((user) => {
      const isUntouched = JSON.stringify(this.defaultsSnapshot()) === startingDefaults;
      if (isFirstLoad && user?.settings && !reopened && isUntouched) {
        this.applyDefaults(user.settings);
      }
      isFirstLoad = false;
    });
  }

  private wantsThumbnail = () => {
    const user = this.adapter.account.user;
    return Boolean(user?.historyEnabled && user.thumbnailsEnabled && user.thumbnailsAvailable);
  };

  private alertError = (error: unknown) =>
    this.adapter.alert(error instanceof Error ? error.message : "Something went wrong");

  private applyDefaults(saved: Record<string, unknown>) {
    const options = this.state as unknown as Record<SavedOption, unknown>;
    for (const key of SAVED_OPTIONS) {
      if (isValidStyleOption(key, saved[key])) {
        options[key] = saved[key];
      }
    }
  }

  // Leaves out the pictures past the cap, so the picker matches the image.
  capMedia = () => {
    if (!this.state.isMediaCapped) {
      const capped = this.cappedMedia;
      this.cappedMedia = [];
      if (capped.length) {
        this.state.hiddenMedia = this.state.hiddenMedia.filter((key) => !capped.includes(key));
      }
    } else if (this.state.mediaCap !== null && this.state.shownPostMedia.length > this.state.mediaCap) {
      const extra = this.state.shownPostMedia.slice(this.state.mediaCap);
      this.cappedMedia = [...this.cappedMedia, ...extra];
      this.state.hiddenMedia = [...this.state.hiddenMedia, ...extra];
    }
  };

  showAllMedia = () => {
    this.state.hiddenMedia = this.state.hiddenMedia.filter((key) => !this.state.postMedia.includes(key));
  };

  // Express Mode's render page starts from a style code.
  applyOptions = (options: Record<string, unknown>) => this.applyDefaults(options);

  defaultsSnapshot = () =>
    Object.fromEntries(SAVED_OPTIONS.map((key) => [key, this.state[key]]));

  // Saves to this browser and, when signed in, to the account.
  saveDefaults = async (): Promise<"account" | "browser" | "account-failed" | "failed"> => {
    const options = this.defaultsSnapshot();
    const isLocal = this.adapter.saveLocalDefaults(options);
    if (this.adapter.account.isSignedIn) {
      if (await this.adapter.account.saveSettings(options)) {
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

  isMediaShown = (key: string) => !this.state.hiddenMedia.includes(key);

  // An animated export shows a single piece of media, so the rest are hidden.
  showOnlyMedia = (key: string, keys: string[]) => {
    this.state.hiddenMedia = keys.filter((other) => other !== key);
  };

  toggleMedia = (key: string) => {
    if (
      this.state.isExporting ||
      (!this.isMediaShown(key) && this.state.postMedia.includes(key) && !this.state.canShowMore)
    ) {
      return;
    }
    this.state.hiddenMedia = this.isMediaShown(key)
      ? [...this.state.hiddenMedia, key]
      : this.state.hiddenMedia.filter((hidden) => hidden !== key);
  };

  openCrop = (key: string, src: string, video?: string) => {
    this.state.cropping = { key, src, video };
  };

  setThumbnail = (key: string, src: string | null) => {
    const rest = { ...this.state.mediaThumbnails };
    delete rest[key];
    this.state.mediaThumbnails = src ? { ...rest, [key]: src } : rest;
  };

  setFrame = (key: string, frame: MediaFrame | null) => {
    const rest = { ...this.state.mediaFrames };
    delete rest[key];
    this.state.mediaFrames = frame ? { ...rest, [key]: frame } : rest;
  };

  // A crop of the whole picture is kept, so a picture its frame would cut
  // down can be shown in full.
  setCrop = (key: string, crop: MediaCrop | null) => {
    const rest = { ...this.state.mediaCrops };
    delete rest[key];
    this.state.mediaCrops = crop ? { ...rest, [key]: crop } : rest;
  };

  timestamp = (createdUtc: number) => formatTimestamp(createdUtc, this.state);

  // Choosing starts from what the counts show, so nothing jumps.
  startChoosing = () => {
    this.state.pickedIds ??= countShownIds(this.state.pickTree, this.state.pickLimits);
    this.state.isChoosing = true;
  };

  togglePick = (id: string) => {
    if (this.state.pickedIds) {
      this.state.pickedIds = togglePick(this.state.pickTree, this.state.pickedIds, id);
    }
  };

  resetPicks = () => {
    this.state.pickedIds = null;
    this.state.isChoosing = false;
  };

  // The checkboxes and dropped replies must never reach an export.
  private finishChoosing = async () => {
    if (this.state.isChoosing) {
      this.state.isChoosing = false;
      await this.adapter.tick();
    }
  };

  commentTimestamp = (createdUtc: number, postUtc: number) =>
    formatCommentTimestamp(createdUtc, postUtc, this.state);

  // iOS often refuses to share once rendering has used up the tap, so if this
  // fails the image is shown with its own Share button, which is a new tap.
  // Null when the person closed the share sheet without sharing.
  private shareFiles = async (files: File[]): Promise<Delivery | null> => {
    if (this.adapter.canShareFile(...files)) {
      try {
        await this.adapter.shareFiles(files);
        return "share";
      } catch (error) {
        if (isCanceled(error)) {
          return null;
        }
      }
    }
    this.closeExported();
    this.state.exported = {
      files,
      urls: files.map((file) => this.adapter.createObjectURL(file)),
    };
    return "share-fallback";
  };

  shareExported = async () => {
    if (!this.state.exported) {
      return;
    }
    try {
      await this.adapter.shareFiles(this.state.exported.files);
      this.closeExported();
    } catch (error) {
      if (!isCanceled(error)) {
        this.adapter.alert("Sharing did not work. Press and hold the image to save it.");
      }
    }
  };

  closeExported = () => {
    if (this.state.exported) {
      this.state.exported.urls.forEach((url) => this.adapter.revokeObjectURL(url));
      this.state.exported = null;
    }
  };

  // Parts of a split post go out together, numbered.
  private deliver = async (
    blobs: Blob[],
    extension: "png" | AnimatedKind,
    share = this.adapter.isTouchDevice()
  ): Promise<Delivery | null> => {
    const base = exportFileName(this.state.alt?.slug ?? "", extension);
    const names = blobs.map((_, index) => (blobs.length > 1 ? partFileName(base, index) : base));
    const delivery = share
      ? await this.shareFiles(
          blobs.map((blob, index) => new File([blob], names[index], { type: blob.type }))
        )
      : await this.saveFiles(blobs, names);
    const [blob] = blobs;
    if (delivery && this.state.post) {
      // A still of the card is taken now, before the preview can change while
      // the export is being recorded.
      const thumbnail = this.wantsThumbnail()
        ? this.adapter.makeThumbnail(blob, extension, this.adapter.findPreview)
        : null;
      thumbnail?.catch(() => {});
      this.adapter.account.recordExport(
        { ...this.state.post, kind: extension, settings: this.defaultsSnapshot() },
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
      const saved = (this.adapter.account.styles ?? []).map((style) =>
        savedStylePreset(style.id, style.name, style.settings)
      );
      const style =
        findStyle(current, BUILT_IN_STYLES)?.id ?? (findStyle(current, saved) ? "saved" : "custom");
      this.adapter.trackExport({
        format,
        source: this.state.post ? this.state.platform : "sample",
        outcome,
        reason,
        delivery,
        style,
        frame: this.state.frameEnabled ? this.state.framePreset : "off",
        signedIn: this.adapter.account.isSignedIn,
        device: this.adapter.isTouchDevice() ? "touch" : "desktop",
        seconds: (this.adapter.now() - started) / 1000,
      });
    } catch {
      // Counting never gets in the way of an export.
    }
  };

  private trackResult = (format: ExportFormat, started: number, delivery: Delivery | null) =>
    this.track(format, started, delivery ? "ok" : "cancelled", "none", delivery ?? "none");

  private trackError = (format: ExportFormat, started: number, error: unknown) =>
    this.track(
      format,
      started,
      "error",
      error instanceof ExportError ? error.reason : "render",
      "none"
    );

  // Browsers can drop downloads started in the same instant, so they're spaced.
  // Past a few, they ask before letting a site save more, or quietly stop,
  // so a longer set comes as one ZIP.
  private saveFiles = async (blobs: Blob[], names: string[]) => {
    if (blobs.length > ZIP_FROM) {
      const entries = await Promise.all(
        blobs.map(async (blob, index) => ({
          name: names[index],
          data: new Uint8Array(await blob.arrayBuffer()),
        }))
      );
      const zipName = names[0].replace(/-1\.[^.]+$/, ".zip");
      this.adapter.downloadBlob(new Blob([zipFiles(entries)], { type: "application/zip" }), zipName);
      return "download" as const;
    }
    for (const [index, blob] of blobs.entries()) {
      if (index) {
        await this.adapter.delay(400);
      }
      this.adapter.downloadBlob(blob, names[index]);
    }
    return "download" as const;
  };

  private capturePng = (fit?: Fit, session?: CaptureSession) =>
    this.adapter.capturePng(this.adapter.findPreview(), fit, session);

  renderPng = () => this.capturePng();

  // Puts the whole post back in the preview before it's captured.
  private holdPreview = async () => {
    this.state.isCapturingParts = true;
    this.state.restoreSplitPreview?.();
    await this.adapter.settle();
  };

  // The photo service takes one image of the whole post.
  private captureWhole = async () => {
    try {
      await this.holdPreview();
      return await this.capturePng();
    } finally {
      this.state.isCapturingParts = false;
    }
  };

  // Each picture gets an image of its own, with the rest of the post around it.
  private capturePhotoParts = async (fit?: Fit): Promise<Blob[]> => {
    const keys = this.state.shownPostMedia;
    const hidden = this.state.hiddenMedia;
    const blobs: Blob[] = [];
    this.adapter.setCapturingPhotos(keys.length);
    await this.holdPreview();
    try {
      await this.adapter.withCaptureSession(async (session) => {
        for (const [index, key] of keys.entries()) {
          this.state.hiddenMedia = [...hidden, ...keys.filter((other) => other !== key)];
          this.state.photoPart = index;
          await this.adapter.settle();
          blobs.push(await this.capturePng(fit, session));
        }
      });
    } finally {
      this.state.hiddenMedia = hidden;
      this.state.photoPart = 0;
      await this.adapter.settle();
      this.state.isCapturingParts = false;
      this.adapter.setCapturingPhotos(0);
    }
    return blobs;
  };

  private captureParts = async (fit?: Fit): Promise<Blob[]> => {
    if (this.state.isSplittingPhotos) {
      return this.capturePhotoParts(fit);
    }
    const node = this.adapter.findPreview();
    await this.holdPreview();
    const blobs: Blob[] = [];
    try {
      // Planned again from the preview as it is now, in case it changed since.
      const plan =
        this.state.splitText && this.state.canSplit
          ? this.adapter.planSplit(node, this.state.splitLimit)
          : null;
      if (!plan) {
        return [await this.capturePng(fit)];
      }
      await this.adapter.withCaptureSession(async (session) => {
        for (const index of plan.groups.keys()) {
          const restore = this.adapter.showPart(node, plan, index);
          try {
            await this.adapter.settle();
            blobs.push(await this.capturePng(fit, session));
          } finally {
            restore();
          }
        }
      });
    } finally {
      await this.adapter.settle();
      this.state.isCapturingParts = false;
    }
    return blobs;
  };

  download = async (share?: boolean) => {
    if (this.state.isExporting) {
      return;
    }
    this.state.isDownloading = true;
    const started = this.adapter.now();
    try {
      await this.finishChoosing();
      const blobs = await this.captureParts();
      this.trackResult("png", started, await this.deliver(blobs, "png", share));
    } catch (error) {
      this.trackError("png", started, error);
      this.alertError(error);
    } finally {
      this.state.isDownloading = false;
    }
  };

  // Uploads the images, split like the download, and makes a public page
  // for them, recorded in history like a download.
  getLink = async () => {
    if (this.state.isExporting) {
      return;
    }
    if (!this.adapter.account.isSignedIn) {
      this.adapter.account.openSheet("Public links need an account. It's free.");
      return;
    }
    if (!this.state.post || !this.state.alt) {
      return;
    }
    this.state.isSharing = true;
    try {
      await this.finishChoosing();
      const post = this.state.post;
      const altText = this.state.alt.text;
      const images: Blob[] = [];
      for (const blob of await this.captureParts(shareScale)) {
        images.push(await this.adapter.fitShareImage(blob));
      }
      const exportId = await this.adapter.account.recordExport(
        { ...post, kind: "png", settings: this.defaultsSnapshot() },
        this.wantsThumbnail() ? () => this.adapter.thumbnailFromBlob(images[0]) : undefined
      );
      this.state.shareLink = await this.adapter.account.createShare({ ...post, altText, exportId }, images);
    } catch (error) {
      this.alertError(error);
    } finally {
      this.state.isSharing = false;
    }
  };

  uploadToPhotoService = async () => {
    if (this.state.isExporting || !this.state.post) {
      return;
    }
    this.state.isUploading = true;
    this.state.photoLink = null;
    this.state.photoCopied = false;
    try {
      await this.finishChoosing();
      this.state.photoLink = await this.adapter.account.uploadToPhotoService(await this.captureWhole());
      this.state.photoCopied = await this.copyPhotoLink();
    } catch (error) {
      this.alertError(error);
    } finally {
      this.state.isUploading = false;
    }
  };

  copyPhotoLink = async () => {
    try {
      await this.adapter.writeClipboardText(this.state.photoLink ?? "");
      return true;
    } catch {
      return false;
    }
  };

  closeShareLink = () => {
    this.state.shareLink = null;
  };

  // Any answer but a yes or "sign in", including the site being down or over
  // its own Cloudflare limits, turns the feature off.
  private askAnimated = async (method: "GET" | "POST"): Promise<AnimatedStatus> => {
    try {
      const res = await this.adapter.fetch("/api/animated", { method });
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
    this.state.animatedStatus = await this.askAnimated("GET");
  };

  // Reddit gives video lengths in whole seconds, so the real length is read
  // before an export is counted against the daily limit.
  private checkVideoGifLength = async () => {
    const url = this.adapter.findPreview().querySelector<HTMLElement>("[data-video]")?.dataset.video;
    const seconds = url ? await this.adapter.videoDuration(url) : null;
    if (seconds === null) {
      throw new ExportError(
        "Couldn't read this video's length, so it can't be saved as a GIF. Try MP4 instead.",
        "video-length"
      );
    }
    if (isTooLong("gif", seconds, true)) {
      throw new ExportError(
        `Only videos up to ${VIDEO_GIF_MAX_SECONDS} seconds can be saved as a GIF.`,
        "video-length"
      );
    }
  };

  private rejectAnimated = (format: ExportFormat, started: number, status: Exclude<AnimatedStatus, "available">) => {
    this.track(format, started, "error", status === "signin" ? "signin" : "limit", "none");
    this.state.animatedStatus = status;
    if (status === "signin") {
      this.adapter.account.openSheet("GIF and MP4 exports need an account. It's free.");
    }
    if (status === "unavailable") {
      // A per-minute limit passes; the daily caps keep it off.
      this.adapter.schedule(this.checkAnimated, 60_000);
    }
  };

  // The card with its GIFs and videos playing. The encoders are large, so
  // they load only when asked for.
  downloadAnimated = async (kind: AnimatedKind, fromVideo = false) => {
    if (this.state.isExporting) {
      return;
    }
    this.state.isDownloading = true;
    this.state.animatedProgress = 0;
    const started = this.adapter.now();
    const format: ExportFormat = kind === "gif" && fromVideo ? "gif-video" : kind;
    try {
      await this.finishChoosing();
      if (fromVideo) {
        await this.checkVideoGifLength();
      }
      const preflight = await this.askAnimated("GET");
      if (preflight !== "available") {
        this.rejectAnimated(format, started, preflight);
        return;
      }
      const node = this.adapter.findPreview();
      await this.adapter.waitForPreview(node);
      const prepared = await this.adapter.prepareAnimatedExport(
        node,
        kind,
        this.state.mediaCrops,
        fromVideo,
        this.adapter.account.user?.longVideos ?? false
      );
      try {
        const status = await this.askAnimated("POST");
        if (status !== "available") {
          this.rejectAnimated(format, started, status);
          return;
        }
        const blob = await prepared.encode((fraction) => {
          this.state.animatedProgress = fraction;
        });
        this.trackResult(format, started, await this.deliver([blob], kind));
      } finally {
        prepared.dispose();
      }
    } catch (error) {
      this.trackError(format, started, error);
      this.alertError(error);
    } finally {
      this.state.isDownloading = false;
      this.state.animatedProgress = null;
    }
  };
}

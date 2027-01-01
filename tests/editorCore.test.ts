import assert from "node:assert/strict";
import { test } from "node:test";

import {
  createEditorState,
  EditorCore,
  ExportError,
  type EditorAdapter,
} from "../src/lib/editorCore.ts";
import type { ExportEvent } from "../src/lib/statsEvent.ts";

const deferred = <T = void>() => {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
};

const setup = (overrides: Partial<EditorAdapter> = {}) => {
  const state = createEditorState();
  state.post = { sourceUrl: "https://x.com/user/status/1", title: "Sample post" };
  state.alt = { text: "Alt text", slug: "sample-post" };
  state.postMedia = ["img-1", "img-2"];

  const alerts: string[] = [];
  const createdUrls: string[] = [];
  const revokedUrls: string[] = [];
  const tracked: ExportEvent[] = [];
  const downloaded: { name: string; blob: Blob }[] = [];
  let urlSeq = 0;

  const previewNode = {
    querySelector: () => ({ dataset: { video: "https://v.redd.it/clip.mp4" } }),
  } as unknown as HTMLElement;

  const baseAdapter: EditorAdapter = {
    account: {
      isSignedIn: true,
      user: {
        createdAt: 1,
        historyEnabled: true,
        thumbnailsEnabled: false,
        thumbnailsAvailable: false,
        photoUploadEnabled: true,
        isAdmin: false,
        settings: null,
        settingsVersion: 0,
        passkeys: [],
        recoveryCodesLeft: 0,
        shortcutKey: null,
      },
      styles: [],
      onChange: () => () => {},
      openSheet: () => {},
      saveSettings: async () => true,
      recordExport: async () => "exp-1",
      createShare: async () => ({ id: "sh-1", url: "https://threadshot.app/s/sh-1", expiresAt: 123, parts: 1 }),
      uploadToPhotoService: async () => "https://photos.example/1",
    },
    setCapturingPhotos: (count) => {
      state.capturingPhotos = count;
    },
    readStoredDefaults: () => ({}),
    takeReopenSettings: () => null,
    saveLocalDefaults: () => true,
    tick: async () => {},
    settle: async () => {},
    delay: async () => {},
    schedule: () => 0,
    now: () => 1000,
    fetch: async () => new Response(JSON.stringify({ available: true }), { status: 200 }),
    alert: (message) => alerts.push(message),
    isTouchDevice: () => false,
    canShareFile: () => false,
    shareFiles: async () => {},
    createObjectURL: () => {
      const url = `blob:threadshot/${++urlSeq}`;
      createdUrls.push(url);
      return url;
    },
    revokeObjectURL: (url) => {
      revokedUrls.push(url);
    },
    writeClipboardText: async () => {},
    downloadBlob: (blob, name) => downloaded.push({ blob, name }),
    findPreview: () => previewNode,
    capturePng: async () => new Blob(["png"], { type: "image/png" }),
    waitForPreview: async () => {},
    withCaptureSession: async (run) => run({ toBlob: async () => new Blob(), toCanvas: async () => ({} as HTMLCanvasElement) }),
    planSplit: () => null,
    showPart: () => () => {},
    fitShareImage: async (blob) => blob,
    makeThumbnail: async () => null,
    thumbnailFromBlob: async () => null,
    videoDuration: async () => 5,
    prepareAnimatedExport: async (_node, kind) => ({
      encode: async (onProgress) => {
        onProgress(1);
        return new Blob(["anim"], { type: kind === "gif" ? "image/gif" : "video/mp4" });
      },
      dispose() {},
    }),
    trackExport: (event) => tracked.push(event),
    ...overrides,
  };

  const core = new EditorCore(state, baseAdapter);
  return { state, core, alerts, createdUrls, revokedUrls, tracked, downloaded };
};

test("acquires export lock synchronously before awaiting finishChoosing and blocks overlapping actions", async () => {
  const tickGate = deferred();
  let captureCalls = 0;
  let shareCalls = 0;
  let uploadCalls = 0;
  let animatedCalls = 0;

  const { state, core } = setup({
    tick: () => tickGate.promise,
    capturePng: async () => {
      captureCalls++;
      return new Blob(["png"], { type: "image/png" });
    },
    prepareAnimatedExport: async () => {
      animatedCalls++;
      return { encode: async () => new Blob(["gif"], { type: "image/gif" }), dispose() {} };
    },
    account: {
      isSignedIn: true,
      user: null,
      styles: [],
      onChange: () => () => {},
      openSheet: () => {},
      saveSettings: async () => true,
      recordExport: async () => null,
      createShare: async () => {
        shareCalls++;
        return { id: "s1", url: "https://threadshot.app/s/s1", expiresAt: 1, parts: 1 };
      },
      uploadToPhotoService: async () => {
        uploadCalls++;
        return "https://photos.example/p1";
      },
    },
  });

  state.isChoosing = true;
  const firstDownload = core.download();

  // Lock must be acquired synchronously before tick() resolves.
  assert.equal(state.isDownloading, true);
  assert.equal(state.isExporting, true);
  assert.equal(state.isChoosing, false);

  // Overlapping calls while finishChoosing() is still awaiting must all be ignored.
  await Promise.all([
    core.download(),
    core.getLink(),
    core.uploadToPhotoService(),
    core.downloadAnimated("gif"),
  ]);
  core.toggleMedia("img-1");
  assert.deepEqual(state.hiddenMedia, []);

  tickGate.resolve();
  await firstDownload;

  assert.equal(captureCalls, 1);
  assert.equal(shareCalls, 0);
  assert.equal(uploadCalls, 0);
  assert.equal(animatedCalls, 0);
  assert.equal(state.isDownloading, false);
  assert.equal(state.isExporting, false);

  // Media toggling works again once the export finishes.
  core.toggleMedia("img-1");
  assert.deepEqual(state.hiddenMedia, ["img-1"]);
});

test("getLink blocks download, upload, animated export, and toggleMedia until complete", async () => {
  const captureGate = deferred<Blob>();
  let downloadAttempts = 0;
  let uploadAttempts = 0;

  const { state, core } = setup({
    capturePng: () => {
      downloadAttempts++;
      return captureGate.promise;
    },
    account: {
      isSignedIn: true,
      user: null,
      styles: [],
      onChange: () => () => {},
      openSheet: () => {},
      saveSettings: async () => true,
      recordExport: async () => "e1",
      createShare: async () => ({ id: "s1", url: "https://threadshot.app/s/s1", expiresAt: 99, parts: 1 }),
      uploadToPhotoService: async () => {
        uploadAttempts++;
        return "https://photos.example/1";
      },
    },
  });

  const linkPromise = core.getLink();
  assert.equal(state.isSharing, true);
  assert.equal(state.isExporting, true);

  await Promise.all([core.download(), core.uploadToPhotoService(), core.downloadAnimated("mp4")]);
  core.toggleMedia("img-1");
  assert.deepEqual(state.hiddenMedia, []);

  captureGate.resolve(new Blob(["png"], { type: "image/png" }));
  await linkPromise;

  assert.equal(downloadAttempts, 1);
  assert.equal(uploadAttempts, 0);
  assert.equal(state.isSharing, false);
  assert.equal(state.isExporting, false);
  assert.equal(state.shareLink?.id, "s1");
});

test("uploadToPhotoService acquires lock before finishChoosing and releases it on error", async () => {
  const tickGate = deferred();
  const { state, core, alerts } = setup({
    tick: () => tickGate.promise,
    capturePng: async () => {
      throw new Error("capture failed");
    },
  });

  state.isChoosing = true;
  const uploadPromise = core.uploadToPhotoService();
  assert.equal(state.isUploading, true);
  assert.equal(state.isExporting, true);

  // Blocked while uploading.
  core.toggleMedia("img-2");
  assert.deepEqual(state.hiddenMedia, []);

  tickGate.resolve();
  await uploadPromise;

  assert.equal(state.isUploading, false);
  assert.equal(state.isExporting, false);
  assert.deepEqual(alerts, ["capture failed"]);
});

test("downloadAnimated acquires lock before finishChoosing and releases progress and lock on failure", async () => {
  const tickGate = deferred();
  const { state, core, alerts, tracked } = setup({
    tick: () => tickGate.promise,
    prepareAnimatedExport: async () => {
      throw new ExportError("too long", "video-length");
    },
  });

  state.isChoosing = true;
  const animPromise = core.downloadAnimated("gif", true);
  assert.equal(state.isDownloading, true);
  assert.equal(state.isExporting, true);
  assert.equal(state.animatedProgress, 0);

  await core.download();
  tickGate.resolve();
  await animPromise;

  assert.equal(state.isDownloading, false);
  assert.equal(state.isExporting, false);
  assert.equal(state.animatedProgress, null);
  assert.deepEqual(alerts, ["too long"]);
  assert.equal(tracked.length, 1);
  assert.equal(tracked[0].outcome, "error");
  assert.equal(tracked[0].reason, "video-length");
});

test("repeated share-sheet fallbacks revoke prior object URLs before creating new ones", async () => {
  const { state, core, createdUrls, revokedUrls } = setup({
    isTouchDevice: () => true,
    canShareFile: () => true,
    shareFiles: async () => {
      throw new Error("share sheet blocked");
    },
  });

  await core.download(true);
  assert.deepEqual(createdUrls, ["blob:threadshot/1"]);
  assert.deepEqual(revokedUrls, []);
  assert.deepEqual(state.exported?.urls, ["blob:threadshot/1"]);

  // Trigger a second fallback export while the first exported preview is still open.
  await core.download(true);
  assert.deepEqual(revokedUrls, ["blob:threadshot/1"]);
  assert.deepEqual(createdUrls, ["blob:threadshot/1", "blob:threadshot/2"]);
  assert.deepEqual(state.exported?.urls, ["blob:threadshot/2"]);

  core.closeExported();
  assert.deepEqual(revokedUrls, ["blob:threadshot/1", "blob:threadshot/2"]);
  assert.equal(state.exported, null);
});

test("ExportError works under Node strip-only execution and preserves reason", () => {
  const error = new ExportError("bad length", "video-length");
  assert.equal(error instanceof Error, true);
  assert.equal(error.message, "bad length");
  assert.equal(error.reason, "video-length");
});


test("animated exports prepare before spending quota and dispose on a refused spend", async () => {
  const calls: string[] = [];
  const { core, state } = setup({
    fetch: async (_input, init) => {
      calls.push(init?.method ?? "GET");
      return Response.json({ available: init?.method === "GET" });
    },
    prepareAnimatedExport: async () => {
      calls.push("prepare");
      return {
        encode: async () => {
          calls.push("encode");
          return new Blob();
        },
        dispose: () => calls.push("dispose"),
      };
    },
  });
  await core.downloadAnimated("mp4");
  assert.deepEqual(calls, ["GET", "prepare", "POST", "dispose"]);
  assert.equal(state.isDownloading, false);
  assert.equal(state.animatedProgress, null);
});

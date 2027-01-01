import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { test } from "node:test";

const MEDIABUNNY_STUB = `
export const ALL_FORMATS = [];
export class Quality {
  constructor(name) { this.name = name; }
}
export class BlobSource {
  constructor(blob) { this.blob = blob; }
}
export class BufferTarget {
  constructor() { this.buffer = null; }
}
export class Mp4OutputFormat {
  constructor(options) { this.options = options; }
}
export class CanvasSource {
  constructor(canvas, options) { this.canvas = canvas; this.options = options; }
  async add() {}
}
export class AudioSampleSource {
  constructor(options) { this.options = options; }
  async add() {}
}
export class AudioSampleSink {
  constructor(track) { this.track = track; }
  async *samples() {}
}
export class CanvasSink {
  constructor(track, options) { this.track = track; this.options = options; }
  async *canvasesAtTimestamps(timestamps) {
    for (const time of timestamps) {
      yield { time, canvas: { width: 16, height: 16 } };
    }
  }
  async getCanvas() { return { canvas: { width: 16, height: 16 } }; }
}
export const canEncodeVideo = async () => true;
export const getFirstEncodableAudioCodec = async () => "aac";
export class Input {
  constructor() { this.disposed = false; }
  async getPrimaryVideoTrack() {
    return {
      canDecode: async () => true,
      getFirstTimestamp: async () => 0,
      computeDuration: async () => 0.1,
      computePacketStats: async () => ({ averagePacketRate: 10 }),
    };
  }
  async getPrimaryAudioTrack() { return null; }
  dispose() { this.disposed = true; }
}
export class Output {
  constructor({ target }) {
    this.target = target;
    globalThis.__lastExportAudioTracks = 0;
  }
  addVideoTrack() {}
  addAudioTrack() {
    globalThis.__lastExportAudioTracks = (globalThis.__lastExportAudioTracks || 0) + 1;
  }
  async start() {}
  async finalize() {
    this.target.buffer = new Uint8Array([0, 0, 0, 24, 102, 116, 121, 112]).buffer;
  }
}
`;

const GIFENC_STUB = `
export const applyPalette = () => new Uint8Array();
export const GIFEncoder = () => ({ writeFrame() {}, finish() {}, bytes: () => new Uint8Array() });
export const quantize = () => [];
`;

const SCREENSHOT_STUB = `
export const domToCanvas = async () => ({
  width: 16,
  height: 16,
  getContext() {
    const data = new Uint8ClampedArray(16 * 16 * 4);
    data.fill(255);
    return {
      getImageData: () => ({ data }),
    };
  },
});
`;

const CAPTURE_STUB = `
export const resolveFontCssText = async () => "";
export const withCaptureSession = async (run) => run({ toCanvas: async () => {
  const { domToCanvas } = await import("modern-screenshot");
  return domToCanvas();
} });
`;

const VIDEO_FRAME_STUB = `
export const fetchVideo = async () => new Blob([new Uint8Array([1, 2, 3, 4])], { type: "video/mp4" });
`;

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "mediabunny") {
      return { url: `data:text/javascript,${encodeURIComponent(MEDIABUNNY_STUB)}`, shortCircuit: true };
    }
    if (specifier === "gifenc") {
      return { url: `data:text/javascript,${encodeURIComponent(GIFENC_STUB)}`, shortCircuit: true };
    }
    if (specifier === "modern-screenshot") {
      return { url: `data:text/javascript,${encodeURIComponent(SCREENSHOT_STUB)}`, shortCircuit: true };
    }
    if (specifier === "./capture") {
      return { url: `data:text/javascript,${encodeURIComponent(CAPTURE_STUB)}`, shortCircuit: true };
    }
    if (specifier === "../components/thread/media/videoFrame") {
      return { url: `data:text/javascript,${encodeURIComponent(VIDEO_FRAME_STUB)}`, shortCircuit: true };
    }
    if (specifier === "./animated" || specifier === "./redditAudio") {
      return nextResolve(`${specifier}.ts`, context);
    }
    return nextResolve(specifier, context);
  },
});

const { exportAnimated } = await import("../src/lib/animatedExport.ts");

const VIDEO_URL = "https://v.redd.it/stalled123/DASH_720.mp4";
const MANIFEST_URL = "https://v.redd.it/stalled123/DASHPlaylist.mpd";
const AUDIO_URL = "https://v.redd.it/stalled123/DASH_AUDIO_128.mp4";
const SAMPLE_MPD = `<MPD><Period><AdaptationSet contentType="audio" mimeType="audio/mp4"><Representation bandwidth="128000"><BaseURL>DASH_AUDIO_128.mp4</BaseURL></Representation></AdaptationSet></Period></MPD>`;

const makeFakeNode = () => {
  const element = {
    dataset: {
      video: VIDEO_URL,
      videoDash: MANIFEST_URL,
      videoHasAudio: "true",
      videoFit: "cover",
    },
  };
  return {
    offsetWidth: 16,
    offsetHeight: 16,
    dataset: {},
    querySelectorAll: () => [element],
  } as unknown as HTMLElement;
};

class FakeOffscreenCanvas {
  width: number;
  height: number;

  constructor(width: number, height: number) {
    this.width = width;
    this.height = height;
  }

  getContext() {
    return {
      canvas: this,
      globalCompositeOperation: "source-over",
      fillStyle: "#000",
      clearRect() {},
      fillRect() {},
      drawImage() {},
    };
  }
}

const withExportGlobals = async (fakeFetch: typeof fetch, run: () => Promise<void>) => {
  const originalFetch = globalThis.fetch;
  const originalOffscreen = globalThis.OffscreenCanvas;
  const originalGetComputedStyle = globalThis.getComputedStyle;

  globalThis.fetch = fakeFetch;
  (globalThis as Record<string, unknown>).OffscreenCanvas = FakeOffscreenCanvas;
  (globalThis as Record<string, unknown>).getComputedStyle = () => ({ backgroundColor: "#000" });

  try {
    await run();
  } finally {
    globalThis.fetch = originalFetch;
    if (originalOffscreen === undefined) {
      delete (globalThis as Record<string, unknown>).OffscreenCanvas;
    } else {
      globalThis.OffscreenCanvas = originalOffscreen;
    }
    if (originalGetComputedStyle === undefined) {
      delete (globalThis as Record<string, unknown>).getComputedStyle;
    } else {
      globalThis.getComputedStyle = originalGetComputedStyle;
    }
  }
};

test("exportAnimated finishes video-only MP4 after deadline when DASH manifest stalls", async () => {
  const seenUrls: string[] = [];
  let manifestAborted = false;

  const fakeFetch: typeof fetch = (input, init) => {
    seenUrls.push(String(input));
    return new Promise<Response>((_, reject) => {
      init?.signal?.addEventListener(
        "abort",
        () => {
          manifestAborted = true;
          reject(init.signal?.reason ?? new DOMException("Aborted", "AbortError"));
        },
        { once: true }
      );
    });
  };

  await withExportGlobals(fakeFetch, async () => {
    const progress: number[] = [];
    const blob = await exportAnimated(
      makeFakeNode(),
      "mp4",
      {},
      (fraction) => progress.push(fraction),
      false,
      false,
      40
    );

    assert.equal(manifestAborted, true);
    assert.deepEqual(seenUrls, [MANIFEST_URL]);
    assert.equal(blob.type, "video/mp4");
    assert.ok(blob.size > 0);
    assert.equal((globalThis as Record<string, unknown>).__lastExportAudioTracks, 0);
    assert.equal(progress.at(-1), 1);
  });
});

test("exportAnimated finishes video-only MP4 after deadline when first audio candidate body read stalls", async () => {
  const seenUrls: string[] = [];
  let audioBodyCanceled = false;

  const fakeFetch: typeof fetch = async (input) => {
    const url = String(input);
    seenUrls.push(url);
    if (url === MANIFEST_URL) {
      return new Response(SAMPLE_MPD, {
        status: 200,
        headers: { "Content-Type": "application/dash+xml" },
      });
    }
    if (url === AUDIO_URL) {
      return new Response(
        new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(new Uint8Array([0, 1, 2]));
          },
          cancel() {
            audioBodyCanceled = true;
          },
        }),
        { status: 200, headers: { "Content-Type": "audio/mp4" } }
      );
    }
    return new Response("Not found", { status: 404 });
  };

  await withExportGlobals(fakeFetch, async () => {
    const blob = await exportAnimated(makeFakeNode(), "mp4", {}, () => {}, false, false, 40);

    assert.equal(audioBodyCanceled, true);
    assert.deepEqual(seenUrls, [MANIFEST_URL, AUDIO_URL]);
    assert.equal(blob.type, "video/mp4");
    assert.ok(blob.size > 0);
    assert.equal((globalThis as Record<string, unknown>).__lastExportAudioTracks, 0);
  });
});

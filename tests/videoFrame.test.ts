import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { test } from "node:test";

import { firstLitFrame } from "../src/components/thread/media/videoFrame.ts";
import type { RedditSubmission } from "../src/types/reddit.ts";

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.endsWith("account.svelte")) {
      return { url: "data:text/javascript,export const account = { user: null };", shortCircuit: true };
    }
    return nextResolve(specifier, context);
  },
});

interface FakeVideoOptions {
  duration: number;
  litAt?: (time: number) => boolean;
}

const createFakeVideo = ({ duration, litAt = () => false }: FakeVideoOptions) => {
  let currentTime = 0;
  const seeks: number[] = [];
  const listeners = new Map<string, Set<() => void>>();

  const video = {
    duration,
    readyState: 2,
    seeking: false,
    videoWidth: 320,
    videoHeight: 180,
    get currentTime() {
      return currentTime;
    },
    set currentTime(value: number) {
      if (!Number.isFinite(value)) {
        throw new TypeError("Failed to set currentTime: non-finite value");
      }
      seeks.push(value);
      currentTime = value;
      const callbacks = [...(listeners.get("seeked") ?? [])];
      for (const callback of callbacks) {
        callback();
      }
    },
    addEventListener(event: string, callback: () => void, options?: { once?: boolean }) {
      let set = listeners.get(event);
      if (!set) {
        set = new Set();
        listeners.set(event, set);
      }
      const wrapped = () => {
        if (options?.once) {
          set?.delete(wrapped);
        }
        callback();
      };
      set.add(wrapped);
    },
    removeEventListener() {
      // Listeners are cleaned up via once in this fake.
    },
    get isLit() {
      return litAt(currentTime);
    },
  };

  return { video: video as unknown as HTMLVideoElement, seeks };
};

const withFakeCanvas = async (run: () => Promise<void>) => {
  const previousDocument = globalThis.document;
  (globalThis as unknown as { document: unknown }).document = {
    createElement(tag: string) {
      assert.equal(tag, "canvas");
      let brightness = 0;
      let label = "frame";
      return {
        width: 0,
        height: 0,
        getContext() {
          return {
            drawImage(source: { isLit?: boolean; currentTime?: number }) {
              brightness = source.isLit ? 200 : 0;
              label = `t=${source.currentTime ?? 0}`;
            },
            getImageData(_x: number, _y: number, width: number, height: number) {
              const data = new Uint8ClampedArray(width * height * 4);
              for (let i = 0; i < data.length; i += 4) {
                data[i] = brightness;
                data[i + 1] = brightness;
                data[i + 2] = brightness;
                data[i + 3] = 255;
              }
              return { data };
            },
          };
        },
        toDataURL() {
          return `data:image/jpeg;base64,${Buffer.from(label).toString("base64")}`;
        },
      };
    },
  };
  try {
    await run();
  } finally {
    (globalThis as unknown as { document: unknown }).document = previousDocument;
  }
};

test("firstLitFrame handles NaN, Infinity, and zero durations without throwing TypeError", async () => {
  await withFakeCanvas(async () => {
    for (const duration of [Number.NaN, Number.POSITIVE_INFINITY, 0]) {
      const { video, seeks } = createFakeVideo({ duration });
      const frame = await firstLitFrame(video);
      assert.ok(frame?.startsWith("data:image/jpeg;base64,"), `duration=${duration}`);
      assert.deepEqual(seeks, [], `duration=${duration} should not seek`);
    }
  });
});

test("firstLitFrame clamps 0.5s clip seeks strictly before clip end and falls back to first decoded frame when dark", async () => {
  await withFakeCanvas(async () => {
    const { video: litClip, seeks: litSeeks } = createFakeVideo({
      duration: 0.5,
      litAt: (time) => time > 0.2 && time < 0.3,
    });
    const litFrame = await firstLitFrame(litClip);
    assert.ok(litFrame?.startsWith("data:image/jpeg;base64,"));
    assert.ok(litSeeks.length > 0);
    assert.ok(litSeeks.every((time) => time >= 0 && time < 0.5), `seeks=${litSeeks.join(",")}`);

    const { video: darkClip, seeks: darkSeeks } = createFakeVideo({
      duration: 0.5,
      litAt: () => false,
    });
    const darkFrame = await firstLitFrame(darkClip);
    assert.ok(darkFrame?.startsWith("data:image/jpeg;base64,"));
    assert.ok(darkSeeks.every((time) => time >= 0 && time < 0.5));
  });
});

test("redditMedia retains preview-less Reddit videos so MP4/GIF controls remain available", async () => {
  const { redditMedia } = await import("../src/components/editor/media.ts");
  const submission = {
    linkType: "video",
    media: {
      reddit_video: {
        fallback_url: "https://v.redd.it/abc123/DASH_720.mp4",
        is_gif: false,
        duration: 12,
        has_audio: true,
        dash_url: "https://v.redd.it/abc123/DASHPlaylist.mpd",
      },
    },
  } as unknown as RedditSubmission;

  assert.deepEqual(redditMedia(submission), [
    {
      key: "https://v.redd.it/abc123/DASH_720.mp4",
      src: "",
      isVideo: true,
      isGif: false,
      video: "https://v.redd.it/abc123/DASH_720.mp4",
      duration: 12,
    },
  ]);
});

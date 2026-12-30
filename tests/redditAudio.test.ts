import assert from "node:assert/strict";
import { test } from "node:test";

import {
  fallbackRedditAudioUrls,
  fetchRedditAudio,
  parseDashAudioUrls,
} from "../src/lib/redditAudio.ts";

const MANIFEST_URL = "https://v.redd.it/abc123/DASHPlaylist.mpd?a=1&b=2";
const VIDEO_URL = "https://v.redd.it/abc123/DASH_720.mp4?source=fallback";

const SAMPLE_MPD = `<?xml version="1.0" encoding="UTF-8"?>
<MPD xmlns="urn:mpeg:dash:schema:mpd:2011">
  <Period>
    <AdaptationSet contentType="video" mimeType="video/mp4">
      <Representation bandwidth="1200000">
        <BaseURL>DASH_720.mp4</BaseURL>
      </Representation>
    </AdaptationSet>
    <AdaptationSet contentType="audio" mimeType="audio/mp4">
      <Representation bandwidth="64000">
        <BaseURL>DASH_AUDIO_64.mp4</BaseURL>
      </Representation>
      <Representation bandwidth="128000">
        <BaseURL>CMAF_AUDIO_128.mp4?sig=a&amp;b=1</BaseURL>
      </Representation>
    </AdaptationSet>
  </Period>
</MPD>`;

test("parseDashAudioUrls selects highest-bitrate audio BaseURL first and decodes XML entities", () => {
  const urls = parseDashAudioUrls(SAMPLE_MPD, MANIFEST_URL);
  assert.deepEqual(urls, [
    "https://v.redd.it/abc123/CMAF_AUDIO_128.mp4?sig=a&b=1",
    "https://v.redd.it/abc123/DASH_AUDIO_64.mp4",
  ]);
});

test("parseDashAudioUrls rejects non-v.redd.it BaseURLs and returns empty array for silent manifests", () => {
  const silentMpd = `<MPD><Period><AdaptationSet contentType="video"><Representation bandwidth="500000"><BaseURL>DASH_480.mp4</BaseURL></Representation></AdaptationSet></Period></MPD>`;
  assert.deepEqual(parseDashAudioUrls(silentMpd, MANIFEST_URL), []);

  const externalMpd = `<MPD><Period><AdaptationSet contentType="audio"><Representation bandwidth="128000"><BaseURL>https://evil.example/audio.mp4</BaseURL></Representation></AdaptationSet></Period></MPD>`;
  assert.deepEqual(parseDashAudioUrls(externalMpd, MANIFEST_URL), []);

  assert.equal(parseDashAudioUrls("<html>not an mpd</html>", MANIFEST_URL), null);
});

test("fallbackRedditAudioUrls resolves known sibling v.redd.it audio filenames", () => {
  const urls = fallbackRedditAudioUrls(VIDEO_URL);
  assert.equal(urls[0], "https://v.redd.it/abc123/DASH_AUDIO_128.mp4");
  assert.ok(urls.includes("https://v.redd.it/abc123/DASH_audio.mp4"));
  assert.ok(urls.includes("https://v.redd.it/abc123/audio"));
  assert.deepEqual(fallbackRedditAudioUrls("https://video.twimg.com/ext_tw_video/1/a.mp4"), []);
});

test("fetchRedditAudio skips all network requests when hasAudio is false or isGif is true", async () => {
  const calls: string[] = [];
  const fetcher: typeof fetch = async (input) => {
    calls.push(String(input));
    return new Response("unexpected", { status: 200 });
  };

  assert.equal(await fetchRedditAudio(VIDEO_URL, { dashUrl: MANIFEST_URL, hasAudio: false, fetcher }), null);
  assert.equal(await fetchRedditAudio(VIDEO_URL, { dashUrl: MANIFEST_URL, isGif: true, fetcher }), null);
  assert.deepEqual(calls, []);
});

test("fetchRedditAudio parses dash_url and falls back to /api/img proxy when direct fetches fail", async () => {
  const calls: string[] = [];
  const audioBytes = new Uint8Array([0, 0, 0, 24, 102, 116, 121, 112]);
  const expectedAudio = "https://v.redd.it/abc123/CMAF_AUDIO_128.mp4?sig=a&b=1";

  const fetcher: typeof fetch = async (input) => {
    const url = String(input);
    calls.push(url);
    if (url.startsWith("https://v.redd.it/")) {
      throw new TypeError("Failed to fetch");
    }
    if (url === `/api/img?u=${encodeURIComponent(MANIFEST_URL)}`) {
      return new Response(SAMPLE_MPD, {
        status: 200,
        headers: { "Content-Type": "application/dash+xml" },
      });
    }
    if (url === `/api/img?u=${encodeURIComponent(expectedAudio)}`) {
      return new Response(audioBytes, {
        status: 200,
        headers: { "Content-Type": "audio/mp4" },
      });
    }
    return new Response("Not found", { status: 404 });
  };

  const blob = await fetchRedditAudio(VIDEO_URL, {
    dashUrl: "https://v.redd.it/abc123/DASHPlaylist.mpd?a=1&amp;b=2",
    hasAudio: true,
    fetcher,
  });

  assert.ok(blob);
  assert.equal(blob.size, audioBytes.byteLength);
  assert.deepEqual(calls, [
    MANIFEST_URL,
    `/api/img?u=${encodeURIComponent(MANIFEST_URL)}`,
    expectedAudio,
    `/api/img?u=${encodeURIComponent(expectedAudio)}`,
  ]);
});

test("fetchRedditAudio falls back to sibling filenames when dash_url is absent", async () => {
  const calls: string[] = [];
  const audioBytes = new Uint8Array([1, 2, 3, 4]);
  const fetcher: typeof fetch = async (input) => {
    const url = String(input);
    calls.push(url);
    if (url === "https://v.redd.it/abc123/DASH_audio.mp4") {
      return new Response(audioBytes, { status: 200, headers: { "Content-Type": "audio/mp4" } });
    }
    return new Response("Not found", { status: 404 });
  };

  const blob = await fetchRedditAudio(VIDEO_URL, { fetcher });
  assert.ok(blob);
  assert.equal(blob.size, audioBytes.byteLength);
  assert.deepEqual(calls, [
    "https://v.redd.it/abc123/DASH_AUDIO_128.mp4",
    "https://v.redd.it/abc123/DASH_AUDIO_64.mp4",
    "https://v.redd.it/abc123/DASH_audio.mp4",
  ]);
});

const stalledFetch = (signal: AbortSignal | null | undefined, onAbort?: () => void) =>
  new Promise<Response>((_, reject) => {
    const abort = () => {
      onAbort?.();
      reject(signal?.reason ?? new DOMException("Aborted", "AbortError"));
    };
    if (signal?.aborted) {
      abort();
      return;
    }
    signal?.addEventListener("abort", abort, { once: true });
  });

const stalledStreamResponse = (contentType: string, onCancel: () => void) =>
  new Response(
    new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array([1, 2, 3]));
      },
      cancel() {
        onCancel();
      },
    }),
    { status: 200, headers: { "Content-Type": contentType } }
  );

test("fetchRedditAudio aborts a stalled direct manifest fetch at the shared deadline without falling back", async () => {
  const calls: string[] = [];
  let abortedCount = 0;

  const fetcher: typeof fetch = (input, init) => {
    calls.push(String(input));
    assert.ok(init?.signal instanceof AbortSignal);
    return stalledFetch(init.signal, () => {
      abortedCount += 1;
    });
  };

  const startedAt = Date.now();
  const blob = await fetchRedditAudio(VIDEO_URL, {
    dashUrl: MANIFEST_URL,
    hasAudio: true,
    timeoutMs: 40,
    fetcher,
  });
  const elapsed = Date.now() - startedAt;

  assert.equal(blob, null);
  assert.equal(abortedCount, 1);
  assert.deepEqual(calls, [MANIFEST_URL]);
  assert.ok(elapsed < 500, `expected abort near deadline, took ${elapsed}ms`);
});

test("fetchRedditAudio passes the shared abort signal to proxy fallback and aborts when proxy stalls", async () => {
  const calls: string[] = [];
  const signals: Array<AbortSignal | null | undefined> = [];
  let proxyAborted = false;

  const fetcher: typeof fetch = async (input, init) => {
    const url = String(input);
    calls.push(url);
    signals.push(init?.signal);
    if (url === MANIFEST_URL) {
      throw new TypeError("Failed to fetch");
    }
    return stalledFetch(init?.signal, () => {
      proxyAborted = true;
    });
  };

  const blob = await fetchRedditAudio(VIDEO_URL, {
    dashUrl: MANIFEST_URL,
    hasAudio: true,
    timeoutMs: 40,
    fetcher,
  });

  assert.equal(blob, null);
  assert.equal(proxyAborted, true);
  assert.deepEqual(calls, [MANIFEST_URL, `/api/img?u=${encodeURIComponent(MANIFEST_URL)}`]);
  assert.ok(signals[0] instanceof AbortSignal);
  assert.equal(signals[0], signals[1]);
  assert.equal(signals[1]?.aborted, true);
});

test("fetchRedditAudio cancels a stalled manifest body read at the deadline without probing fallbacks", async () => {
  const calls: string[] = [];
  let bodyCanceled = false;

  const fetcher: typeof fetch = async (input, init) => {
    calls.push(String(input));
    assert.ok(init?.signal instanceof AbortSignal);
    return stalledStreamResponse("application/dash+xml", () => {
      bodyCanceled = true;
    });
  };

  const blob = await fetchRedditAudio(VIDEO_URL, {
    dashUrl: MANIFEST_URL,
    hasAudio: true,
    timeoutMs: 40,
    fetcher,
  });

  assert.equal(blob, null);
  assert.equal(bodyCanceled, true);
  assert.deepEqual(calls, [MANIFEST_URL]);
});

test("fetchRedditAudio shares one deadline across manifest and a stalled first audio candidate body read", async () => {
  const calls: string[] = [];
  const signals: Array<AbortSignal | null | undefined> = [];
  let audioBodyCanceled = false;
  const expectedFirstAudio = "https://v.redd.it/abc123/CMAF_AUDIO_128.mp4?sig=a&b=1";

  const fetcher: typeof fetch = async (input, init) => {
    const url = String(input);
    calls.push(url);
    signals.push(init?.signal);
    if (url === MANIFEST_URL) {
      await new Promise((resolve) => setTimeout(resolve, 20));
      return new Response(SAMPLE_MPD, {
        status: 200,
        headers: { "Content-Type": "application/dash+xml" },
      });
    }
    if (url === expectedFirstAudio) {
      return stalledStreamResponse("audio/mp4", () => {
        audioBodyCanceled = true;
      });
    }
    return new Response("Not found", { status: 404 });
  };

  const startedAt = Date.now();
  const blob = await fetchRedditAudio(VIDEO_URL, {
    dashUrl: MANIFEST_URL,
    hasAudio: true,
    timeoutMs: 60,
    fetcher,
  });
  const elapsed = Date.now() - startedAt;

  assert.equal(blob, null);
  assert.equal(audioBodyCanceled, true);
  assert.deepEqual(calls, [MANIFEST_URL, expectedFirstAudio]);
  assert.ok(signals[0] instanceof AbortSignal);
  assert.equal(signals[0], signals[1]);
  assert.equal(signals[1]?.aborted, true);
  assert.ok(elapsed < 500, `expected shared deadline abort, took ${elapsed}ms`);
});

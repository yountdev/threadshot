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

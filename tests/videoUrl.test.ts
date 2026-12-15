import assert from "node:assert/strict";
import { test } from "node:test";

import { isVideoUrl, videoFetchUrl } from "../src/components/thread/media/videoFrame.ts";

test("loads every video through the caching media proxy", () => {
  const gif = "https://preview.redd.it/abc.gif?format=mp4&s=x";
  assert.ok(isVideoUrl(gif));
  assert.equal(videoFetchUrl(gif), `/api/img?u=${encodeURIComponent(gif)}`);
  const reddit = "https://v.redd.it/abc/DASH_720.mp4";
  assert.equal(videoFetchUrl(reddit), `/api/img?u=${encodeURIComponent(reddit)}`);
  const x = "https://video.twimg.com/ext_tw_video/1/pu/vid/720x1280/a.mp4";
  assert.equal(videoFetchUrl(x), `/api/img?u=${encodeURIComponent(x)}`);
  assert.equal(isVideoUrl("https://evilpreview.redd.it/a.mp4"), false);
  assert.equal(isVideoUrl("https://attacker.example/a.mp4"), false);
});

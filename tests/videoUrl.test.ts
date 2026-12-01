import assert from "node:assert/strict";
import { test } from "node:test";

import { isVideoUrl, videoFetchUrl } from "../src/components/thread/media/videoFrame.ts";

test("loads Reddit GIF copies through the image proxy and other videos directly", () => {
  const gif = "https://preview.redd.it/abc.gif?format=mp4&s=x";
  assert.ok(isVideoUrl(gif));
  assert.equal(videoFetchUrl(gif), `/api/img?u=${encodeURIComponent(gif)}`);
  assert.equal(videoFetchUrl("https://v.redd.it/abc/DASH_720.mp4"), "https://v.redd.it/abc/DASH_720.mp4");
  assert.equal(isVideoUrl("https://evilpreview.redd.it/a.mp4"), false);
  assert.equal(isVideoUrl("https://attacker.example/a.mp4"), false);
});

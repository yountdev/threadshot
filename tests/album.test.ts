import assert from "node:assert/strict";
import { test } from "node:test";

import { albumItems, gifVideo } from "../src/components/thread/media/album.ts";

test("walks gallery order and skips items with no picture", () => {
  const items = albumItems({
    gallery_data: { items: [{ media_id: "second" }, { media_id: "missing" }, { media_id: "first" }] },
    media_metadata: {
      first: { "s": { "u": "https://i.redd.it/first.jpg" } },
      second: { "s": { gif: "https://i.redd.it/second.gif", mp4: "https://i.redd.it/second.mp4" } },
      missing: {},
      extra: { "s": { "u": "https://i.redd.it/extra.jpg" } },
    },
  });
  assert.deepEqual(
    items.map((item) => item.url),
    ["https://i.redd.it/second.gif", "https://i.redd.it/first.jpg"]
  );
});

test("falls back to metadata order when the gallery list is absent and skips mp4-only items", () => {
  const items = albumItems({
    media_metadata: {
      one: { "s": { "u": "https://preview.redd.it/one.jpg" } },
      two: { "s": { mp4: "https://preview.redd.it/two.mp4" } },
      three: { "s": { gif: "https://i.redd.it/three.gif", mp4: "https://preview.redd.it/three.mp4" } },
    },
  });
  assert.deepEqual(items.map((item) => [item.id, item.url]), [
    ["one", "https://preview.redd.it/one.jpg"],
    ["three", "https://i.redd.it/three.gif"],
  ]);
  assert.ok(items.every((item) => !item.url.endsWith(".mp4")));
});

test("keeps an animated item's MP4 copy from Reddit's hosts only", () => {
  const items = albumItems({
    media_metadata: {
      moving: { "s": { gif: "https://i.redd.it/a.gif", mp4: "https://preview.redd.it/a.gif?format=mp4&s=x" } },
      crafted: { "s": { gif: "https://i.redd.it/b.gif", mp4: "https://attacker.example/b.mp4" } },
      still: { "s": { "u": "https://preview.redd.it/c.jpg" } },
    },
  });
  assert.deepEqual(items.map((item) => item.video), [
    "https://preview.redd.it/a.gif?format=mp4&s=x",
    undefined,
    undefined,
  ]);
});

const preview = (mp4: string) => ({
  images: [{ source: { url: "", width: 1, height: 1 }, resolutions: [], variants: { mp4: { source: { url: mp4, width: 1, height: 1 } } } }],
});

test("plays a GIF posted as a picture from its MP4 copy", () => {
  const mp4 = "https://preview.redd.it/abc.gif?format=mp4&s=x";
  assert.equal(gifVideo({ url: "https://i.redd.it/abc.gif", preview: preview(mp4) }), mp4);
  assert.equal(gifVideo({ url: "https://i.redd.it/abc.jpg", preview: preview(mp4) }), undefined);
  assert.equal(gifVideo({ url: "https://i.redd.it/abc.gif", preview: preview("https://evil.example/a.mp4") }), undefined);
  assert.equal(gifVideo({ url: "https://i.redd.it/abc.gif" }), undefined);
});

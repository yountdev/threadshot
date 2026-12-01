import assert from "node:assert/strict";
import { test } from "node:test";

import { SAVED_OPTIONS } from "../src/lib/savedOptions.ts";
import {
  STYLE_DEFAULTS,
  decodeStyle,
  describeStyle,
  encodeStyle,
  isDefaultStyle,
  stylePath,
} from "../src/lib/styleCode.ts";

test("every saved option has a rule", () => {
  assert.deepEqual(Object.keys(STYLE_DEFAULTS).sort(), [...SAVED_OPTIONS].sort());
});

test("defaults encode to an empty code and decode back", () => {
  const code = encodeStyle(STYLE_DEFAULTS);
  assert.equal(code, "1e30");
  assert.deepEqual(decodeStyle(code), STYLE_DEFAULTS);
});

test("round trips a changed style", () => {
  const style = {
    ...STYLE_DEFAULTS,
    theme: "dark",
    frameEnabled: true,
    framePreset: "story",
    frameColor: "#123abc",
    framePadding: 48,
    showXReplies: true,
  };
  const decoded = decodeStyle(encodeStyle(style));
  assert.deepEqual(decoded, style);
  assert.match(stylePath(style), /^\/style\/1[A-Za-z0-9_-]+$/);
});

test("only changed options go in the code", () => {
  const short = encodeStyle({ ...STYLE_DEFAULTS, theme: "dark" });
  assert.ok(short.length < 30, short);
});

test("bad values fall back to defaults", () => {
  const code =
    "1" +
    btoa(
      JSON.stringify({
        theme: "neon",
        frameColor: "url(https://example.com/track.png)",
        framePadding: 9999,
        imageColumns: 2.5,
        hideWatermark: "yes",
        unknown: 1,
        frameRadius: 0,
      })
    ).replace(/=+$/, "");
  const decoded = decodeStyle(code);
  assert.ok(decoded);
  assert.deepEqual(decoded, { ...STYLE_DEFAULTS, frameRadius: 0 });
});

test("ignores unknown keys when encoding", () => {
  assert.equal(encodeStyle({ ...STYLE_DEFAULTS, secret: "x" }), encodeStyle(STYLE_DEFAULTS));
});

test("rejects codes that are not style codes", () => {
  assert.equal(decodeStyle(""), null);
  assert.equal(decodeStyle("2e30"), null);
  assert.equal(decodeStyle("1!!"), null);
  assert.equal(decodeStyle("1" + btoa("[1]")), null);
  assert.equal(decodeStyle("1" + btoa("not json")), null);
  assert.equal(decodeStyle("1" + "A".repeat(3000)), null);
});

test("describes the look", () => {
  assert.ok(isDefaultStyle(STYLE_DEFAULTS));
  const lines = describeStyle({
    ...STYLE_DEFAULTS,
    theme: "dark",
    frameEnabled: true,
    frameColor: "#2f9e6e",
  });
  assert.deepEqual(lines, ["Dark card", "Instagram post frame, Jade", "3 settings changed from the defaults"]);
});

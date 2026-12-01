import assert from "node:assert/strict";
import { test } from "node:test";

import { FRAME_PRESETS, FRAME_SWATCHES } from "../src/lib/frame.ts";
import { SAVED_OPTIONS } from "../src/lib/savedOptions.ts";
import { decodeStyle, encodeStyle, STYLE_DEFAULTS } from "../src/lib/styleCode.ts";
import {
  BUILT_IN_STYLES,
  STYLE_KEYS,
  findStyle,
  pickStyleSettings,
  savedStylePreset,
  styleChanges,
} from "../src/lib/stylePresets.ts";

const byId = (id: string) => BUILT_IN_STYLES.find((style) => style.id === id)!;

test("every style sets every style key to a saved option", () => {
  for (const key of STYLE_KEYS) {
    assert.ok((SAVED_OPTIONS as readonly string[]).includes(key), key);
  }
  for (const style of BUILT_IN_STYLES) {
    assert.deepEqual(Object.keys(style.settings).sort(), [...STYLE_KEYS].sort());
  }
});

test("styles use known frame sizes and colors and have unique ids", () => {
  const ids = new Set(BUILT_IN_STYLES.map((style) => style.id));
  assert.equal(ids.size, BUILT_IN_STYLES.length);
  for (const style of BUILT_IN_STYLES) {
    assert.ok(FRAME_PRESETS.some((preset) => preset.id === style.settings.framePreset));
    assert.ok(FRAME_SWATCHES.some((swatch) => swatch.value === style.settings.frameColor));
  }
});

test("no two styles look the same", () => {
  for (const style of BUILT_IN_STYLES) {
    assert.equal(findStyle(style.settings, BUILT_IN_STYLES)?.id, style.id);
  }
});

test("a frameless style matches whatever frame was left behind", () => {
  const current = { ...byId("sunset").settings, ...styleChanges(byId("classic")) };
  assert.equal(current.frameColor, byId("sunset").settings.frameColor);
  assert.equal(findStyle(current, BUILT_IN_STYLES)?.id, "classic");
});

test("an edited style is custom", () => {
  assert.equal(findStyle({ ...byId("dark").settings, showLogo: true }, BUILT_IN_STYLES), undefined);
});

test("only style keys are picked", () => {
  assert.deepEqual(pickStyleSettings({ theme: "dark", topLevelComments: 4 }), { theme: "dark" });
});

test("Classic is the editor's defaults", () => {
  assert.deepEqual(byId("classic").settings, pickStyleSettings(STYLE_DEFAULTS));
});

test("every built-in style survives a style link", () => {
  for (const style of BUILT_IN_STYLES) {
    const decoded = decodeStyle(encodeStyle({ ...STYLE_DEFAULTS, ...style.settings }))!;
    assert.deepEqual(pickStyleSettings(decoded), style.settings, style.id);
  }
});

test("a saved style keeps only valid style settings", () => {
  const saved = savedStylePreset("abc", "Mine", {
    theme: "dark",
    frameColor: "url(javascript:alert(1))",
    topLevelComments: 9,
    isCensorUsernames: true,
  });
  assert.equal(saved.id, "saved:abc");
  assert.equal(saved.settings.theme, "dark");
  assert.equal(saved.settings.frameColor, STYLE_DEFAULTS.frameColor);
  assert.deepEqual(Object.keys(saved.settings).sort(), [...STYLE_KEYS].sort());
  assert.equal(findStyle(saved.settings, [saved, ...BUILT_IN_STYLES])?.id, "saved:abc");
});

import assert from "node:assert/strict";
import { test } from "node:test";

import {
  ANIMATED_RESULTS,
  DELIVERIES,
  DEVICES,
  FORMATS,
  FRAMES,
  OUTCOMES,
  REASONS,
  SOURCES,
  STYLES,
  animatedDataPoint,
  exportDataPoint,
  isStatsOn,
  loadDataPoint,
  parseExportEvent,
  parseSample,
  roundSeconds,
} from "../src/lib/statsEvent.ts";
import { BUILT_IN_STYLES } from "../src/lib/stylePresets.ts";

const valid = () => ({
  format: "png",
  source: "reddit",
  outcome: "ok",
  reason: "none",
  delivery: "download",
  style: "saved",
  frame: "instagram",
  signedIn: true,
  device: "touch",
  seconds: 1.5,
});

test("accepts a valid event", () => {
  assert.deepEqual(parseExportEvent(valid()), valid());
});

test("rejects missing fields", () => {
  for (const key of Object.keys(valid())) {
    const body: Record<string, unknown> = valid();
    delete body[key];
    assert.equal(parseExportEvent(body), null, key);
  }
});

test("rejects off-list values for every field", () => {
  for (const key of ["format", "source", "outcome", "reason", "delivery", "style", "frame", "device"]) {
    for (const bad of ["nope", "", 5, null, ["png"]]) {
      assert.equal(parseExportEvent({ ...valid(), [key]: bad }), null, `${key}=${String(bad)}`);
    }
  }
});

test("rejects a non-boolean signedIn and a non-number seconds", () => {
  for (const bad of ["true", 1, 0, null, undefined]) {
    assert.equal(parseExportEvent({ ...valid(), signedIn: bad }), null);
  }
  for (const bad of ["1", null, undefined]) {
    assert.equal(parseExportEvent({ ...valid(), seconds: bad }), null);
  }
});

test("rejects arrays, null and strings", () => {
  assert.equal(parseExportEvent(null), null);
  assert.equal(parseExportEvent(undefined), null);
  assert.equal(parseExportEvent([valid()]), null);
  assert.equal(parseExportEvent("png"), null);
  assert.equal(parseExportEvent(JSON.stringify(valid())), null);
});

test("ignores extra fields", () => {
  const parsed = parseExportEvent({ ...valid(), url: "https://example.com/post", title: "hi" });
  assert.deepEqual(parsed, valid());
  assert.equal(parsed !== null && "url" in parsed, false);
});

test("rounds seconds to 0.5 and caps at 120", () => {
  const seconds = (value: number) => parseExportEvent({ ...valid(), seconds: value })?.seconds;
  assert.equal(seconds(1.2), 1);
  assert.equal(seconds(1.3), 1.5);
  assert.equal(seconds(2), 2);
  assert.equal(seconds(119.8), 120);
  assert.equal(seconds(500), 120);
  assert.equal(seconds(Infinity), 0);
  assert.equal(seconds(-3), 0);
  assert.equal(seconds(Number.NaN), 0);
  assert.equal(seconds(0), 0);
  assert.equal(roundSeconds(0.25), 0.5);
});

test("style accepts built-in ids, saved and custom, but not saved:abc", () => {
  for (const style of BUILT_IN_STYLES) {
    assert.equal(parseExportEvent({ ...valid(), style: style.id })?.style, style.id);
    assert.ok(STYLES.includes(style.id));
  }
  assert.equal(parseExportEvent({ ...valid(), style: "saved" })?.style, "saved");
  assert.equal(parseExportEvent({ ...valid(), style: "custom" })?.style, "custom");
  assert.equal(parseExportEvent({ ...valid(), style: "saved:abc" }), null);
});

test("frame accepts off and preset ids", () => {
  assert.equal(parseExportEvent({ ...valid(), frame: "off" })?.frame, "off");
  assert.equal(parseExportEvent({ ...valid(), frame: "instagram" })?.frame, "instagram");
  assert.equal(parseExportEvent({ ...valid(), frame: "16:9" })?.frame, "16:9");
  assert.equal(parseExportEvent({ ...valid(), frame: "17:9" }), null);
});

test("every listed value for the fixed fields is accepted", () => {
  const lists = { format: FORMATS, source: SOURCES, outcome: OUTCOMES, reason: REASONS, delivery: DELIVERIES, device: DEVICES, frame: FRAMES };
  for (const [key, list] of Object.entries(lists)) {
    for (const value of list) {
      assert.equal(parseExportEvent({ ...valid(), [key]: value })?.[key as "format"], value);
    }
  }
});

test("exportDataPoint keeps blob order and doubles", () => {
  const event = parseExportEvent(valid());
  assert.ok(event);
  const point = exportDataPoint(event, "abc123", 10);
  assert.deepEqual(point.indexes, ["export"]);
  assert.deepEqual(point.blobs, [
    "png",
    "reddit",
    "ok",
    "none",
    "download",
    "saved",
    "instagram",
    "yes",
    "touch",
    "abc123",
  ]);
  assert.deepEqual(point.doubles, [1.5, 10]);
  assert.equal(exportDataPoint({ ...event, signedIn: false }, "b", 1).blobs[7], "no");
});

test("animatedDataPoint and loadDataPoint have 10 blobs with build last", () => {
  for (const result of ANIMATED_RESULTS) {
    const point = animatedDataPoint(result, "b1");
    assert.deepEqual(point.indexes, ["animated"]);
    assert.equal(point.blobs.length, 10);
    assert.equal(point.blobs[0], result);
    assert.equal(point.blobs[9], "b1");
    assert.deepEqual(point.doubles, [0, 1]);
  }
  const load = loadDataPoint("hn", "b2", 4);
  assert.deepEqual(load.indexes, ["load"]);
  assert.equal(load.blobs.length, 10);
  assert.equal(load.blobs[0], "hn");
  assert.equal(load.blobs[9], "b2");
  assert.deepEqual(load.doubles, [0, 4]);
});

test("parseSample takes integers 1 to 1000, else 1", () => {
  assert.equal(parseSample(1), 1);
  assert.equal(parseSample("10"), 10);
  assert.equal(parseSample(1000), 1000);
  for (const bad of [0, -5, 1001, 2.5, "abc", "", null, undefined, Number.NaN, Infinity]) {
    assert.equal(parseSample(bad), 1, String(bad));
  }
});

test("isStatsOn is on unless set to off", () => {
  assert.equal(isStatsOn("off"), false);
  assert.equal(isStatsOn("on"), true);
  assert.equal(isStatsOn(undefined), true);
  assert.equal(isStatsOn(""), true);
  assert.equal(isStatsOn("OFF"), true);
});

import assert from "node:assert/strict";
import { test } from "node:test";

import {
  ALT_TEXT_MAX,
  cleanReportDetails,
  cleanShareEntry,
  heldIdFromKey,
  heldKey,
  holdsAtOnce,
  imageInfo,
  isReportReason,
  isShareId,
  newShareId,
  partCount,
  partParam,
  preservedIdFromKey,
  SHARE_MAX_PARTS,
  shareIdFromKey,
  shareKey,
  shareKeys,
  preservedKey,
  quotaRefusal,
  REPORT_DETAILS_MAX,
  SHARE_DAILY_CAP,
  SHARE_LIVE_MAX,
  SHARE_MAX_BYTES,
  SHARE_MAX_HEIGHT,
  SHARE_MAX_WIDTH,
  SHARE_MIN_SIDE,
  SHARE_SITE_DAILY_CAP,
  SHARE_STORAGE_BUDGET,
  shareView,
  toShare,
  type ShareQuota,
} from "../src/server/sharesCore.ts";

const ALPHABET = "abcdefghijkmnpqrstuvwxyz23456789";

const png = (width: number, height: number, chunk = "IHDR") => {
  const bytes = new Uint8Array(33);
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const view = new DataView(bytes.buffer);
  view.setUint32(8, 13);
  bytes.set([...chunk].map((c) => c.charCodeAt(0)), 12);
  view.setUint32(16, width);
  view.setUint32(20, height);
  return bytes;
};

// SOI, an APP0 segment, then the given marker segment (SOF0 by default).
const jpeg = (width: number, height: number, marker = 0xc0) => {
  const app0 = [0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00];
  const sof = [0xff, marker, 0x00, 0x11, 0x08, height >> 8, height & 0xff, width >> 8, width & 0xff, 0x03, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
  return new Uint8Array([0xff, 0xd8, ...app0, ...sof]);
};

test("new share ids use the 32-character alphabet and pass isShareId", () => {
  for (let i = 0; i < 200; i++) {
    const id = newShareId();
    assert.equal(id.length, 8);
    assert.ok(isShareId(id));
    for (const char of id) {
      assert.ok(ALPHABET.includes(char), char);
    }
  }
  assert.equal(ALPHABET.length, 32);
});

test("isShareId rejects wrong lengths, uppercase, look-alikes and non-strings", () => {
  assert.equal(isShareId("abcd2345"), true);
  assert.equal(isShareId("abcd234"), false);
  assert.equal(isShareId("abcd23456"), false);
  assert.equal(isShareId(""), false);
  assert.equal(isShareId("ABCD2345"), false);
  for (const bad of ["0", "o", "1", "l"]) {
    assert.equal(isShareId(`abcd234${bad}`), false, bad);
  }
  for (const bad of [undefined, null, 12345678, {}, ["abcd2345"]]) {
    assert.equal(isShareId(bad), false);
  }
});

test("imageInfo reads PNG and JPEG headers", () => {
  assert.deepEqual(imageInfo(png(800, 1200)), { type: "image/png", width: 800, height: 1200 });
  assert.deepEqual(imageInfo(jpeg(640, 480)), { type: "image/jpeg", width: 640, height: 480 });
  assert.deepEqual(imageInfo(jpeg(640, 480, 0xc2)), { type: "image/jpeg", width: 640, height: 480 });
});

test("imageInfo accepts the size limits exactly", () => {
  assert.ok(imageInfo(png(SHARE_MIN_SIDE, SHARE_MIN_SIDE)));
  assert.ok(imageInfo(png(SHARE_MAX_WIDTH, SHARE_MAX_HEIGHT)));
});

test("imageInfo rejects empty, oversized, GIF and malformed input", () => {
  assert.equal(imageInfo(new Uint8Array(0)), null);
  const big = new Uint8Array(SHARE_MAX_BYTES + 1);
  big.set(png(800, 800));
  assert.equal(imageInfo(big), null);
  const gif = new Uint8Array(40);
  gif.set([0x47, 0x49, 0x46, 0x38, 0x39, 0x61]);
  assert.equal(imageInfo(gif), null);
  assert.equal(imageInfo(png(800, 800, "IDAT")), null);
  assert.equal(imageInfo(png(800, 800).slice(0, 32)), null);
});

test("imageInfo rejects sizes outside the limits", () => {
  assert.equal(imageInfo(png(SHARE_MIN_SIDE - 1, 800)), null);
  assert.equal(imageInfo(png(800, SHARE_MIN_SIDE - 1)), null);
  assert.equal(imageInfo(png(SHARE_MAX_WIDTH + 1, 800)), null);
  assert.equal(imageInfo(png(800, SHARE_MAX_HEIGHT + 1)), null);
  assert.equal(imageInfo(jpeg(SHARE_MIN_SIDE - 1, 800)), null);
  assert.equal(imageInfo(jpeg(SHARE_MAX_WIDTH + 1, 800)), null);
});

test("imageInfo rejects a JPEG that reaches SOS before a frame, or is truncated", () => {
  const app0 = [0xff, 0xe0, 0x00, 0x04, 0, 0];
  const sos = [0xff, 0xda, 0x00, 0x08, 1, 1, 0, 0, 0x3f, 0, 0, 0, 0, 0];
  assert.equal(imageInfo(new Uint8Array([0xff, 0xd8, ...app0, ...sos])), null);
  assert.equal(imageInfo(jpeg(640, 480).slice(0, 12)), null);
  assert.equal(imageInfo(jpeg(640, 480).slice(0, 22)), null);
  assert.equal(imageInfo(new Uint8Array([0xff, 0xd8])), null);
});

test("cleanShareEntry canonicalises a valid entry", () => {
  const entry = cleanShareEntry({
    sourceUrl: "https://x.com/jack/status/20?s=20",
    title: "  First   tweet ",
    altText: "  A tweet that says hello  ",
    exportId: "abc_123-x",
  });
  assert.deepEqual(entry, {
    platform: "x",
    sourceUrl: "https://x.com/jack/status/20",
    title: "First tweet",
    altText: "A tweet that says hello",
    exportId: "abc_123-x",
    parts: 1,
  });
});

test("cleanShareEntry rejects missing alt text, non-post and http URLs", () => {
  const ok = { sourceUrl: "https://x.com/jack/status/20", title: "t", altText: "alt" };
  assert.ok(cleanShareEntry(ok));
  assert.equal(cleanShareEntry({ ...ok, altText: undefined }), null);
  assert.equal(cleanShareEntry({ ...ok, altText: "   " }), null);
  assert.equal(cleanShareEntry({ ...ok, sourceUrl: "https://x.com/jack" }), null);
  assert.equal(cleanShareEntry({ ...ok, sourceUrl: "http://x.com/jack/status/20" }), null);
  assert.equal(cleanShareEntry({ ...ok, title: "" }), null);
});

test("cleanShareEntry keeps exportId only when well formed", () => {
  const base = { sourceUrl: "https://x.com/jack/status/20", title: "t", altText: "alt" };
  assert.equal(cleanShareEntry({ ...base, exportId: "ok-id_1" })?.exportId, "ok-id_1");
  assert.equal(cleanShareEntry({ ...base, exportId: "a".repeat(64) })?.exportId, "a".repeat(64));
  assert.equal(cleanShareEntry({ ...base, exportId: "a".repeat(65) })?.exportId, null);
  assert.equal(cleanShareEntry({ ...base, exportId: "" })?.exportId, null);
  assert.equal(cleanShareEntry({ ...base, exportId: "a/b" })?.exportId, null);
  assert.equal(cleanShareEntry({ ...base, exportId: 5 })?.exportId, null);
  assert.equal(cleanShareEntry(base)?.exportId, null);
});

test("alt text is cut with an ellipsis, and control characters go but newlines stay", () => {
  const base = { sourceUrl: "https://x.com/jack/status/20", title: "t" };
  const long = cleanShareEntry({ ...base, altText: "a".repeat(ALT_TEXT_MAX + 50) })!.altText;
  assert.equal(Array.from(long).length, ALT_TEXT_MAX);
  assert.ok(long.endsWith("…"));
  const exact = "b".repeat(ALT_TEXT_MAX);
  assert.equal(cleanShareEntry({ ...base, altText: exact })!.altText, exact);
  const cleaned = cleanShareEntry({ ...base, altText: "one\u0000\u0007\u001b two\nthree\u007f" })!.altText;
  assert.equal(cleaned, "one two\nthree");
});

test("report reasons and holds", () => {
  assert.equal(isReportReason("spam"), true);
  assert.equal(isReportReason("child-safety"), true);
  assert.equal(isReportReason("toString"), false);
  assert.equal(isReportReason("nope"), false);
  assert.equal(isReportReason(3), false);
  assert.equal(holdsAtOnce("child-safety"), true);
  assert.equal(holdsAtOnce("spam"), false);
});

test("cleanReportDetails trims, caps and nulls", () => {
  assert.equal(cleanReportDetails("  hello  "), "hello");
  assert.equal(cleanReportDetails("   "), null);
  assert.equal(cleanReportDetails(""), null);
  assert.equal(cleanReportDetails(undefined), null);
  assert.equal(cleanReportDetails(5), null);
  assert.equal(cleanReportDetails("x".repeat(REPORT_DETAILS_MAX + 10))!.length, REPORT_DETAILS_MAX);
  assert.equal(cleanReportDetails("\u0000\u0001"), null);
});

test("shareView maps rows to what a visitor sees", () => {
  const now = 1_000_000;
  const future = now + 1000;
  assert.deepEqual(shareView(null, now), { state: "missing" });
  assert.deepEqual(shareView({ status: "pending", expires_at: future }, now), { state: "missing" });
  assert.deepEqual(shareView({ status: "uploading", expires_at: future }, now), { state: "missing" });
  assert.deepEqual(shareView({ status: "removed", expires_at: future }, now), { state: "removed" });
  assert.deepEqual(shareView({ status: "removed", expires_at: now - 1 }, now), { state: "removed" });
  assert.deepEqual(shareView({ status: "deleted", expires_at: future }, now), { state: "deleted" });
  assert.deepEqual(shareView({ status: "expired", expires_at: future }, now), { state: "expired" });
  assert.deepEqual(shareView({ status: "live", expires_at: now }, now), { state: "expired" });
  assert.deepEqual(shareView({ status: "live", expires_at: now - 1 }, now), { state: "expired" });
  assert.deepEqual(shareView({ status: "held", expires_at: now - 1 }, now), { state: "expired" });
  assert.deepEqual(shareView({ status: "held", expires_at: future }, now), { state: "held" });
  assert.deepEqual(shareView({ status: "live", expires_at: future }, now), { state: "live" });
  assert.deepEqual(shareView({ status: "weird", expires_at: future }, now), { state: "missing" });
});

test("quotaRefusal picks the right refusal in order", () => {
  const fine: ShareQuota = { today: 0, up: 0, site_today: 0, stored: 0, blocked: 0 };
  assert.equal(quotaRefusal(fine), null);
  assert.equal(quotaRefusal({ ...fine, today: SHARE_DAILY_CAP - 1, up: SHARE_LIVE_MAX - 1 }), null);
  assert.equal(quotaRefusal({ ...fine, blocked: 1, today: SHARE_DAILY_CAP })?.status, 403);
  assert.equal(quotaRefusal({ ...fine, today: SHARE_DAILY_CAP, up: SHARE_LIVE_MAX })?.status, 429);
  assert.equal(quotaRefusal({ ...fine, up: SHARE_LIVE_MAX })?.status, 409);
  assert.equal(quotaRefusal({ ...fine, site_today: SHARE_SITE_DAILY_CAP })?.status, 503);
  assert.equal(quotaRefusal({ ...fine, stored: SHARE_STORAGE_BUDGET - SHARE_MAX_BYTES }), null);
  assert.equal(quotaRefusal({ ...fine, stored: SHARE_STORAGE_BUDGET - SHARE_MAX_BYTES + 1 })?.status, 503);
});

test("toShare maps held to held and everything else to live", () => {
  const row = {
    id: "abcd2345",
    created_at: 1,
    expires_at: 2,
    status: "held",
    title: "t",
    source_url: "https://x.com/a/status/1",
    platform: "x",
  };
  assert.deepEqual(toShare(row), {
    id: "abcd2345",
    createdAt: 1,
    expiresAt: 2,
    status: "held",
    title: "t",
    sourceUrl: "https://x.com/a/status/1",
    platform: "x",
  });
  assert.equal(toShare({ ...row, status: "live" }).status, "live");
  assert.equal(toShare({ ...row, status: "pending" }).status, "live");
});

test("expiresIn counts down whole days", async () => {
  const { expiresIn } = await import("../src/lib/expiry.ts");
  const now = Date.UTC(2026, 11, 3);
  const day = 24 * 60 * 60 * 1000;
  assert.equal(expiresIn(now + 30 * day, now), "Expires in 30 days");
  assert.equal(expiresIn(now + 11.5 * day, now), "Expires in 12 days");
  assert.equal(expiresIn(now + 2 * day, now), "Expires in 2 days");
  assert.equal(expiresIn(now + 0.8 * day, now), "Expires tomorrow");
  assert.equal(expiresIn(now + 0.2 * day, now), "Expires today");
});

test("a link's images are keyed by part, the first at the plain key", () => {
  assert.equal(shareKey("abcdefgh"), "shares/abcdefgh");
  assert.equal(shareKey("abcdefgh", 1), "shares/abcdefgh");
  assert.equal(shareKey("abcdefgh", 3), "shares/abcdefgh/3");
  assert.deepEqual(shareKeys("abcdefgh", 3), ["shares/abcdefgh", "shares/abcdefgh/2", "shares/abcdefgh/3"]);
  assert.deepEqual(shareKeys("abcdefgh", undefined), ["shares/abcdefgh"]);
  assert.deepEqual(shareKeys("abcdefgh", 2, heldKey), ["held/abcdefgh", "held/abcdefgh/2"]);
  assert.deepEqual(shareKeys("abcdefgh", 2, preservedKey), ["preserved/abcdefgh", "preserved/abcdefgh/2"]);
});

test("part counts and part numbers stay in range", () => {
  assert.equal(partCount(5), 5);
  assert.equal(partCount(0), 1);
  assert.equal(partCount(SHARE_MAX_PARTS + 1), 1);
  assert.equal(partCount("3"), 1);
  assert.equal(partParam(null, 3), 1);
  assert.equal(partParam("3", 3), 3);
  assert.equal(partParam("4", 3), null);
  assert.equal(partParam("0", 3), null);
  assert.equal(partParam("2.5", 3), null);
});

test("image keys map back to their link", () => {
  assert.equal(shareIdFromKey("shares/abcdefgh"), "abcdefgh");
  assert.equal(shareIdFromKey("shares/abcdefgh/2"), "abcdefgh");
  assert.equal(shareIdFromKey(`shares/abcdefgh/${SHARE_MAX_PARTS + 1}`), null);
  assert.equal(shareIdFromKey("shares/abcdefgh/1"), "abcdefgh");
  assert.equal(shareIdFromKey("shares/AAAAAAAA"), null);
  assert.equal(shareIdFromKey("other/abcdefgh"), null);
  assert.equal(preservedIdFromKey("preserved/abcdefgh"), "abcdefgh");
  assert.equal(preservedIdFromKey("preserved/abcdefgh/2"), "abcdefgh");
  assert.equal(preservedIdFromKey(`preserved/abcdefgh/${SHARE_MAX_PARTS + 1}`), null);
  assert.equal(preservedIdFromKey("shares/abcdefgh"), null);
  assert.equal(heldIdFromKey("held/abcdefgh"), "abcdefgh");
  assert.equal(heldIdFromKey("held/abcdefgh/3"), "abcdefgh");
  assert.equal(heldIdFromKey(`held/abcdefgh/${SHARE_MAX_PARTS + 1}`), null);
  assert.equal(heldIdFromKey("shares/abcdefgh"), null);
});

test("a new link asks for a sane number of images", () => {
  const body = { sourceUrl: "https://x.com/a/status/1", title: "t", altText: "alt" };
  assert.equal(cleanShareEntry(body)?.parts, 1);
  assert.equal(cleanShareEntry({ ...body, parts: 9 })?.parts, 9);
  assert.equal(cleanShareEntry({ ...body, parts: 0 }), null);
  assert.equal(cleanShareEntry({ ...body, parts: SHARE_MAX_PARTS + 1 }), null);
});

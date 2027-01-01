import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { DatabaseSync } from "node:sqlite";

import {
  ALT_TEXT_MAX,
  cleanReportDetails,
  cleanShareEntry,
  heldIdFromKey,
  heldKey,
  holdsAtOnce,
  imageInfo,
  INSERT_SHARE_SQL,
  isReportReason,
  isShareId,
  newShareId,
  partCount,
  partParam,
  preservedIdFromKey,
  preservedKey,
  quotaRefusal,
  READ_SITE_STATS_SQL,
  RECONCILE_SITE_STATS_SQL,
  releaseShareBytesSql,
  REPORT_DETAILS_MAX,
  RESERVE_SITE_STATS_SQL,
  SHARE_DAILY_CAP,
  SHARE_LIVE_MAX,
  SHARE_MAX_BYTES,
  SHARE_MAX_HEIGHT,
  SHARE_MAX_PARTS,
  SHARE_MAX_WIDTH,
  SHARE_MIN_SIDE,
  SHARE_SITE_DAILY_CAP,
  SHARE_STORAGE_BUDGET,
  SHARE_TTL_MS,
  shareIdFromKey,
  shareKey,
  shareKeys,
  shareView,
  SITE_STATS_SQL,
  toShare,
  type ShareQuota,
  type SiteStatsRow,
  USER_QUOTA_SQL,
} from "../src/server/sharesCore.ts";
import { DAY_MS, startOfUtcDay } from "../src/lib/time.ts";

const ALPHABET = "abcdefghijkmnpqrstuvwxyz23456789";

const png = (width: number, height: number, chunk = "IHDR") => {
  const bytes = new Uint8Array(33);
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const view = new DataView(bytes.buffer);
  view.setUint32(8, 13);
  bytes.set([...chunk].map((char) => char.charCodeAt(0)), 12);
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
  // Multi-part shares reserve SHARE_MAX_BYTES * parts against the storage budget.
  assert.equal(quotaRefusal({ ...fine, stored: SHARE_STORAGE_BUDGET - SHARE_MAX_BYTES }, 1), null);
  assert.equal(quotaRefusal({ ...fine, stored: SHARE_STORAGE_BUDGET - SHARE_MAX_BYTES }, 2)?.status, 503);
  assert.equal(quotaRefusal({ ...fine, stored: SHARE_STORAGE_BUDGET - SHARE_MAX_BYTES }, SHARE_MAX_PARTS)?.status, 503);
  assert.equal(quotaRefusal({ ...fine, stored: SHARE_STORAGE_BUDGET - SHARE_MAX_BYTES * SHARE_MAX_PARTS }, SHARE_MAX_PARTS), null);
  assert.equal(
    quotaRefusal({ ...fine, stored: SHARE_STORAGE_BUDGET - SHARE_MAX_BYTES * SHARE_MAX_PARTS + 1 }, SHARE_MAX_PARTS)?.status,
    503
  );
  // Out-of-range parts normalize to 1 via partCount.
  assert.equal(quotaRefusal({ ...fine, stored: SHARE_STORAGE_BUDGET - SHARE_MAX_BYTES }, 0), null);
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

const SHARE_SCHEMA = ["0001_accounts.sql", "0002_export_history.sql", "0007_share_pages.sql", "0012_share_parts.sql", "0014_share_site_stats.sql"]
  .map((name) => readFileSync(new URL(`../migrations/${name}`, import.meta.url), "utf8"))
  .join("\n");

const openShareDb = () => {
  const db = new DatabaseSync(":memory:");
  db.exec(SHARE_SCHEMA);
  return db;
};

const insertShareAtomic = (db: DatabaseSync, id: string, userId: string, now: number, parts = 1) => {
  const dayStart = startOfUtcDay(now);
  const expiresAt = now + SHARE_TTL_MS;
  const result = db
    .prepare(INSERT_SHARE_SQL)
    .run(id, userId, null, now, expiresAt, "x", "https://x.com/a/status/1", "t", "alt", dayStart, parts);
  db.prepare(RESERVE_SITE_STATS_SQL).run(id, dayStart, SHARE_MAX_BYTES * parts);
  return Number(result.changes);
};

test("INSERT_SHARE_SQL and RESERVE_SITE_STATS_SQL enforce multi-part budget and UTC day rollover", () => {
  const db = openShareDb();
  const day1 = Date.UTC(2026, 11, 1, 12, 0);
  const day1Start = startOfUtcDay(day1);

  // Near the 8 GiB budget: 5 MiB left allows a 1-part share, but refuses a 2-part share.
  db.prepare("UPDATE share_site_stats SET day_start = ?, site_today = 0, stored_bytes = ? WHERE id = 1").run(
    day1Start,
    SHARE_STORAGE_BUDGET - SHARE_MAX_BYTES
  );
  assert.equal(insertShareAtomic(db, "aaaaaaaa", "u1", day1, 2), 0);
  let stats = db.prepare(READ_SITE_STATS_SQL).get() as unknown as SiteStatsRow;
  assert.equal(stats.site_today, 0);
  assert.equal(stats.stored_bytes, SHARE_STORAGE_BUDGET - SHARE_MAX_BYTES);

  // 1-part share fits exactly.
  assert.equal(insertShareAtomic(db, "bbbbbbbb", "u1", day1, 1), 1);
  stats = db.prepare(READ_SITE_STATS_SQL).get() as unknown as SiteStatsRow;
  assert.equal(stats.site_today, 1);
  assert.equal(stats.stored_bytes, SHARE_STORAGE_BUDGET);

  // Next share is refused because budget is full.
  assert.equal(insertShareAtomic(db, "cccccccc", "u2", day1, 1), 0);

  // Site daily cap blocks more creates on day1, then resets on day2.
  db.prepare("UPDATE share_site_stats SET day_start = ?, site_today = ?, stored_bytes = 0 WHERE id = 1").run(
    day1Start,
    SHARE_SITE_DAILY_CAP
  );
  assert.equal(insertShareAtomic(db, "dddddddd", "u2", day1, 1), 0);
  const day2 = day1 + DAY_MS;
  assert.equal(insertShareAtomic(db, "eeeeeeee", "u2", day2, 3), 1);
  stats = db.prepare(READ_SITE_STATS_SQL).get() as unknown as SiteStatsRow;
  assert.equal(stats.day_start, startOfUtcDay(day2));
  assert.equal(stats.site_today, 1);
  assert.equal(stats.stored_bytes, SHARE_MAX_BYTES * 3);
});

test("a stale quota check cannot reserve the last multipart slot twice", () => {
  const db = openShareDb();
  const now = Date.UTC(2026, 11, 1, 12);
  const dayStart = startOfUtcDay(now);
  const slots = SHARE_SITE_DAILY_CAP - 1;
  const bytes = SHARE_STORAGE_BUDGET - 2 * SHARE_MAX_BYTES;
  db.prepare("UPDATE share_site_stats SET day_start = ?, site_today = ?, stored_bytes = ? WHERE id = 1").run(
    dayStart,
    slots,
    bytes
  );
  const snapshot = db.prepare(READ_SITE_STATS_SQL).get() as unknown as SiteStatsRow;
  const quota = { today: 0, up: 0, blocked: 0, site_today: snapshot.site_today, stored: snapshot.stored_bytes };
  assert.equal(quotaRefusal(quota, 2), null);
  assert.equal(insertShareAtomic(db, "aaaaaaaa", "u1", now, 2), 1);
  assert.equal(quotaRefusal(quota, 2), null);
  assert.equal(insertShareAtomic(db, "bbbbbbbb", "u2", now, 2), 0);
  const stats = db.prepare(READ_SITE_STATS_SQL).get() as unknown as SiteStatsRow;
  assert.equal(stats.site_today, SHARE_SITE_DAILY_CAP);
  assert.equal(stats.stored_bytes, SHARE_STORAGE_BUDGET);
});

test("INSERT_SHARE_SQL enforces per-user daily cap, live max, and user blocklist", () => {
  const db = openShareDb();
  const now = Date.UTC(2026, 11, 2, 12, 0);
  const dayStart = startOfUtcDay(now);

  // Per-user daily cap.
  for (let i = 0; i < SHARE_DAILY_CAP; i++) {
    const id = `aaa2222${"abcdefghij"[i]}`;
    assert.equal(insertShareAtomic(db, id, "u1", now, 1), 1);
  }
  assert.equal(insertShareAtomic(db, "aaa2222z", "u1", now, 1), 0);
  const userQuota = db.prepare(USER_QUOTA_SQL).get("u1", dayStart, now) as { today: number; up: number; blocked: number };
  assert.equal(userQuota.today, SHARE_DAILY_CAP);
  assert.equal(userQuota.up, SHARE_DAILY_CAP);
  assert.equal(userQuota.blocked, 0);

  // Blocked user cannot create links.
  db.prepare("INSERT INTO share_blocks (kind, value, created_at, reason) VALUES ('user', 'u2', ?, 'rules')").run(now);
  assert.equal(insertShareAtomic(db, "bbb2222a", "u2", now, 1), 0);

  // Per-user live max (across prior days so daily cap is not hit).
  const old = now - 2 * DAY_MS;
  const seed = db.prepare(
    `INSERT INTO shares (id, user_id, created_at, expires_at, status, platform, source_url, title, alt_text, bytes, parts)
     VALUES (?, 'u3', ?, ?, 'live', 'x', 'https://x.com/a/status/1', 't', 'alt', 1000, 1)`
  );
  for (let i = 0; i < SHARE_LIVE_MAX; i++) {
    const id = `ccc22${String(i).padStart(3, "a").replace(/0/g, "x").replace(/1/g, "y")}`;
    seed.run(id, old, now + SHARE_TTL_MS);
  }
  assert.equal(insertShareAtomic(db, "ccc22zzz", "u3", now, 1), 0);
});

test("82 small 20-part shares record actual bytes on upload and allow the 83rd share", () => {
  const db = openShareDb();
  const now = Date.UTC(2026, 11, 3, 12, 0);
  const actualBytes = 100_000;
  const reserved = SHARE_MAX_BYTES * SHARE_MAX_PARTS;
  const alphabet = "abcdefghijkmnpqrstuvwxyz23456789";

  for (let i = 0; i < 82; i++) {
    const id = `share${alphabet[Math.floor(i / 32)]}${alphabet[i % 32]}a`;
    const userId = `u${Math.floor(i / SHARE_DAILY_CAP)}`;
    assert.equal(insertShareAtomic(db, id, userId, now, SHARE_MAX_PARTS), 1);
    // Simulate upload completion replacing reserved 100 MiB with actual 100 KB.
    db.prepare("UPDATE share_site_stats SET stored_bytes = MAX(0, stored_bytes + ?) WHERE id = 1").run(
      actualBytes - reserved
    );
    db.prepare("UPDATE shares SET status = 'live', bytes = ? WHERE id = ?").run(actualBytes, id);
  }

  const stats = db.prepare(READ_SITE_STATS_SQL).get() as unknown as SiteStatsRow;
  assert.equal(stats.stored_bytes, 82 * actualBytes);
  assert.equal(stats.site_today, 82);

  // 83rd 20-part share succeeds.
  assert.equal(insertShareAtomic(db, "sharezzb", "u99", now, SHARE_MAX_PARTS), 1);
  const after = db.prepare(READ_SITE_STATS_SQL).get() as unknown as SiteStatsRow;
  assert.equal(after.stored_bytes, 82 * actualBytes + reserved);
});

test("releaseShareBytesSql subtracts actual or reserved bytes, clamps at zero, and keeps preserved shares counted", () => {
  const db = openShareDb();
  const now = Date.UTC(2026, 11, 4, 12, 0);
  const dayStart = startOfUtcDay(now);

  // Pending 4-part share (20 MiB reserved) + live share (250 KB) + preserved removed share (500 KB).
  assert.equal(insertShareAtomic(db, "aaaaaaaa", "u1", now, 4), 1);
  assert.equal(insertShareAtomic(db, "bbbbbbbb", "u1", now, 1), 1);
  db.prepare("UPDATE share_site_stats SET stored_bytes = MAX(0, stored_bytes + ?) WHERE id = 1").run(
    250_000 - SHARE_MAX_BYTES
  );
  db.prepare("UPDATE shares SET status = 'live', bytes = 250000 WHERE id = 'bbbbbbbb'").run();
  db.prepare(
    `INSERT INTO shares (id, user_id, created_at, expires_at, status, platform, source_url, title, alt_text, bytes, preserved, removed_at, parts)
     VALUES ('cccccccc', 'u1', ?, ?, 'removed', 'x', 'https://x.com/a/status/1', 't', 'alt', 500000, 1, ?, 1)`
  ).run(now, now + SHARE_TTL_MS, now);
  db.prepare(RECONCILE_SITE_STATS_SQL).run(dayStart);

  let stats = db.prepare(READ_SITE_STATS_SQL).get() as unknown as SiteStatsRow;
  assert.equal(stats.stored_bytes, SHARE_MAX_BYTES * 4 + 250_000 + 500_000);

  // Deleting u1's shares releases pending (20 MiB) + live (250 KB), leaving preserved (500 KB).
  db.prepare(releaseShareBytesSql("user_id = ?")).run("u1");
  db.prepare("UPDATE shares SET status = 'deleted' WHERE user_id = ? AND status IN ('pending', 'uploading', 'live', 'held')").run("u1");

  stats = db.prepare(READ_SITE_STATS_SQL).get() as unknown as SiteStatsRow;
  assert.equal(stats.stored_bytes, 500_000);

  const computed = db.prepare(SITE_STATS_SQL).get(dayStart) as { site_today: number; stored: number };
  assert.equal(computed.stored, 500_000);

  // Decrementing below zero clamps at 0.
  db.prepare("UPDATE share_site_stats SET stored_bytes = 100 WHERE id = 1").run();
  assert.equal(insertShareAtomic(db, "dddddddd", "u2", now, 1), 1);
  db.prepare("UPDATE share_site_stats SET stored_bytes = 100 WHERE id = 1").run();
  db.prepare(releaseShareBytesSql("id = ?")).run("dddddddd");
  stats = db.prepare(READ_SITE_STATS_SQL).get() as unknown as SiteStatsRow;
  assert.equal(stats.stored_bytes, 0);
});

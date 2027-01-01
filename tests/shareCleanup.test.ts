import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { DatabaseSync } from "node:sqlite";

import {
  CRON_SUBREQUEST_LIMIT,
  SubrequestBudget,
} from "../src/server/cleanupBudget.ts";
import { runNightlyCleanup } from "../src/server/nightlyCleanup.ts";
import {
  BATCH,
  cleanupShares,
  PRESERVED_SWEEP_CURSOR_KEY,
  ROW_BATCH,
  SWEEP_CURSOR_KEY,
  SWEEP_GRACE_MS,
  SWEEP_PAGES,
} from "../src/server/shareCleanup.ts";
import {
  DELETED_KEEP_MS,
  READ_SITE_STATS_SQL,
  REMOVED_KEEP_MS,
  SHARE_MAX_BYTES,
  SHARE_MAX_PARTS,
  SHARE_TTL_MS,
  SHARE_UPLOAD_WINDOW_MS,
  type SiteStatsRow,
} from "../src/server/sharesCore.ts";
import { CURSOR_KEY as THUMBNAIL_CURSOR_KEY, PAGE_SIZE as THUMBNAIL_PAGE_SIZE } from "../src/server/thumbnailCleanup.ts";
import { startOfUtcDay } from "../src/lib/time.ts";

const NOW = Date.UTC(2026, 11, 1, 4, 17);
const OLD = new Date(NOW - 2 * SWEEP_GRACE_MS);
const MIGRATION = [
  "0001_accounts.sql",
  "0007_share_pages.sql",
  "0012_share_parts.sql",
  "0013_query_indexes.sql",
  "0014_share_site_stats.sql",
]
  .map((name) => readFileSync(new URL(`../migrations/${name}`, import.meta.url), "utf8"))
  .join("\n");

interface Seed {
  id: string;
  status?: string;
  created_at?: number;
  expires_at?: number;
  removed_at?: number | null;
  preserved?: number;
  parts?: number;
  bytes?: number | null;
}

const setup = (seeds: Seed[], keys: Record<string, Date | undefined> = {}) => {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec(MIGRATION);
  const insert = sqlite.prepare(
    `INSERT INTO shares (id, user_id, created_at, expires_at, status, platform, source_url, title, alt_text, removed_at, preserved, parts, bytes)
     VALUES (?, 'u1', ?, ?, ?, 'x', 'https://x.com/a/status/1', 't', 'alt', ?, ?, ?, ?)`
  );
  for (const seed of seeds) {
    insert.run(
      seed.id,
      seed.created_at ?? NOW - 1000,
      seed.expires_at ?? NOW + SHARE_TTL_MS,
      seed.status ?? "live",
      seed.removed_at ?? null,
      seed.preserved ?? 0,
      seed.parts ?? 1,
      seed.bytes ?? null
    );
  }
  const db = {
    prepare: (sql: string) => ({
      bind: (...values: unknown[]) => ({
        async all<T>() {
          return { results: sqlite.prepare(sql).all(...(values as never[])) as T[] };
        },
      }),
    }),
  };
  const objects = new Map(Object.entries(keys).map(([key, uploaded]) => [key, uploaded ?? OLD]));
  const bucket = {
    async list(options: { prefix: string; startAfter?: string; limit: number }) {
      const sorted = [...objects.keys()]
        .filter((key) => key.startsWith(options.prefix))
        .filter((key) => options.startAfter === undefined || key > options.startAfter)
        .sort();
      const page = sorted.slice(0, options.limit);
      return {
        objects: page.map((key) => ({ key, uploaded: objects.get(key)! })),
        truncated: sorted.length > options.limit,
      };
    },
    async delete(deleted: string[]) {
      assert.ok(deleted.length <= 1000);
      for (const key of deleted) objects.delete(key);
    },
  };
  const kv = new Map<string, string>();
  const cursor = {
    get: async (key: string) => kv.get(key) ?? null,
    put: async (key: string, value: string) => void kv.set(key, value),
    delete: async (key: string) => void kv.delete(key),
  };
  const status = (id: string) =>
    (sqlite.prepare("SELECT status FROM shares WHERE id = ?").get(id) as { status: string } | undefined)?.status;
  const ids = () => (sqlite.prepare("SELECT id FROM shares ORDER BY id").all() as { id: string }[]).map((r) => r.id);
  const siteStats = () => sqlite.prepare(READ_SITE_STATS_SQL).get() as unknown as SiteStatsRow;
  return { db, sqlite, bucket, cursor, objects, kv, status, ids, siteStats };
};

const A = "aaaaaaaa";
const B = "bbbbbbbb";
const C = "cccccccc";
const D = "dddddddd";

test("live and held links past expiry become expired and lose their image", async () => {
  const t = setup(
    [
      { id: A, status: "live", expires_at: NOW - 1 },
      { id: B, status: "held", expires_at: NOW },
      { id: C, status: "live", expires_at: NOW + 1 },
    ],
    { [`shares/${A}`]: undefined, [`shares/${B}`]: undefined, [`shares/${C}`]: undefined }
  );
  const result = await cleanupShares(t.bucket, t.db, t.cursor, NOW);
  assert.equal(result.expired, 2);
  assert.equal(t.status(A), "expired");
  assert.equal(t.status(B), "expired");
  assert.equal(t.status(C), "live");
  assert.deepEqual([...t.objects.keys()], [`shares/${C}`]);
});

test("stale pending and uploading links are deleted, newer ones left alone", async () => {
  const cutoff = NOW - SHARE_UPLOAD_WINDOW_MS - SWEEP_GRACE_MS;
  const t = setup(
    [
      { id: A, status: "pending", created_at: cutoff },
      { id: B, status: "uploading", created_at: cutoff - 5000 },
      { id: C, status: "pending", created_at: cutoff + 1 },
      { id: D, status: "uploading", created_at: NOW - 1000 },
    ],
    {
      [`shares/${A}`]: new Date(NOW),
      [`shares/${B}`]: new Date(NOW),
      [`shares/${C}`]: new Date(NOW),
      [`shares/${D}`]: new Date(NOW),
    }
  );
  const result = await cleanupShares(t.bucket, t.db, t.cursor, NOW);
  assert.equal(result.abandoned, 2);
  assert.equal(t.status(A), "deleted");
  assert.equal(t.status(B), "deleted");
  assert.equal(t.status(C), "pending");
  assert.equal(t.status(D), "uploading");
  assert.deepEqual([...t.objects.keys()].sort(), [`shares/${C}`, `shares/${D}`]);
});

test("expired and deleted rows are purged DELETED_KEEP_MS after expiry", async () => {
  const t = setup([
    { id: A, status: "expired", expires_at: NOW - DELETED_KEEP_MS },
    { id: B, status: "deleted", expires_at: NOW - DELETED_KEEP_MS - 1 },
    { id: C, status: "expired", expires_at: NOW - DELETED_KEEP_MS + 1 },
    { id: D, status: "deleted", expires_at: NOW - 1000 },
  ]);
  const result = await cleanupShares(t.bucket, t.db, t.cursor, NOW);
  assert.equal(result.purged, 2);
  assert.deepEqual(t.ids(), [C, D]);
});

test("a link that expires this run is kept for the purge window", async () => {
  const t = setup([{ id: A, status: "live", expires_at: NOW - 1 }]);
  const result = await cleanupShares(t.bucket, t.db, t.cursor, NOW);
  assert.deepEqual(result, { expired: 1, abandoned: 0, purged: 0, orphans: 0 });
  assert.deepEqual(t.ids(), [A]);
});

test("removed rows are purged only after REMOVED_KEEP_MS, and preserved images go then", async () => {
  const t = setup(
    [
      { id: A, status: "removed", removed_at: NOW - REMOVED_KEEP_MS, preserved: 1 },
      { id: B, status: "removed", removed_at: NOW - REMOVED_KEEP_MS + 1, preserved: 1 },
      { id: C, status: "removed", removed_at: NOW - REMOVED_KEEP_MS - 1000, preserved: 0 },
      { id: D, status: "removed", removed_at: NOW - DELETED_KEEP_MS - 1000, preserved: 0 },
    ],
    { [`preserved/${A}`]: undefined, [`preserved/${B}`]: undefined, [`preserved/${C}`]: undefined }
  );
  const result = await cleanupShares(t.bucket, t.db, t.cursor, NOW);
  assert.equal(result.purged, 2);
  assert.deepEqual(t.ids(), [B, D]);
  // preserved/C had preserved = 0 and its row was purged, so the preserved/ orphan sweep removes it too.
  assert.deepEqual([...t.objects.keys()].sort(), [`preserved/${B}`]);
});

test("orphan sweep deletes old unreferenced images, keeps fresh and live ones", async () => {
  const E = "eeeeeeee";
  const F = "ffffffff";
  const t = setup([{ id: A, status: "live" }, { id: B, status: "held" }, { id: F, status: "expired", expires_at: NOW - 1000 }], {
    [`shares/${A}`]: undefined,
    [`shares/${B}`]: undefined,
    [`shares/${C}`]: undefined,
    [`shares/${D}`]: new Date(NOW - SWEEP_GRACE_MS + 1000),
    [`shares/${E}`]: new Date(NOW - SWEEP_GRACE_MS),
    [`shares/${F}`]: undefined,
    "shares/not-an-id": undefined,
    "shares/AAAAAAAA": undefined,
    "other/cccccccc": undefined,
  });
  const result = await cleanupShares(t.bucket, t.db, t.cursor, NOW);
  assert.equal(result.orphans, 3);
  assert.deepEqual(
    [...t.objects.keys()].sort(),
    [`shares/${A}`, `shares/${B}`, `shares/${D}`, "other/cccccccc", "shares/AAAAAAAA", "shares/not-an-id"].sort()
  );
});

test("an image whose live row has already expired is an orphan", async () => {
  const t = setup([{ id: A, status: "live", expires_at: NOW + 5 }, { id: B, status: "live", expires_at: NOW + 10 }], {
    [`shares/${A}`]: undefined,
    [`shares/${B}`]: undefined,
  });
  // The step 1 update runs first, so an expired row never reaches the sweep as live.
  const result = await cleanupShares(t.bucket, t.db, t.cursor, NOW + 7);
  assert.equal(result.expired, 1);
  assert.deepEqual([...t.objects.keys()], [`shares/${B}`]);
});

test("saves a cursor when pages remain and clears it when done", async () => {
  const total = SWEEP_PAGES * BATCH + 5;
  const keys: Record<string, undefined> = {};
  const names = Array.from({ length: total }, (_, i) => {
    // Eight characters from the id alphabet, in sorted order.
    const alphabet = "abcdefghijkmnpqrstuvwxyz23456789";
    const id = `aaaaa${alphabet[Math.floor(i / 1024)]}${alphabet[Math.floor(i / 32) % 32]}${alphabet[i % 32]}`;
    return id;
  });
  for (const id of names) keys[`shares/${id}`] = undefined;
  const t = setup([], keys);

  const first = await cleanupShares(t.bucket, t.db, t.cursor, NOW);
  assert.equal(first.orphans, SWEEP_PAGES * BATCH);
  assert.equal(t.kv.get(SWEEP_CURSOR_KEY), `shares/${[...names].sort()[SWEEP_PAGES * BATCH - 1]}`);
  assert.equal(t.objects.size, 5);

  const second = await cleanupShares(t.bucket, t.db, t.cursor, NOW);
  assert.equal(second.orphans, 5);
  assert.equal(t.kv.has(SWEEP_CURSOR_KEY), false);
  assert.equal(t.objects.size, 0);
});

test("works without a cursor store and with an empty bucket", async () => {
  const t = setup([{ id: A, status: "live" }], { [`shares/${B}`]: undefined });
  const result = await cleanupShares(t.bucket, t.db, null, NOW);
  assert.deepEqual(result, { expired: 0, abandoned: 0, purged: 0, orphans: 1 });
  const empty = setup([]);
  assert.deepEqual(await cleanupShares(empty.bucket, empty.db, empty.cursor, NOW), {
    expired: 0,
    abandoned: 0,
    purged: 0,
    orphans: 0,
  });
});

const report = (t: ReturnType<typeof setup>, sql: string) => (t.db.prepare(sql).bind().all());

test("a held link with an open child-safety report keeps its image past expiry", async () => {
  const t = setup([{ id: A, status: "held", expires_at: NOW - 1 }], { [`shares/${A}`]: OLD });
  await report(
    t,
    `INSERT INTO share_reports (id, share_id, created_at, reason, reporter) VALUES ('r1', '${A}', ${NOW - 5}, 'child-safety', 'k1')`
  );
  const result = await cleanupShares(t.bucket, t.db, t.cursor, NOW);
  assert.equal(result.expired, 0);
  assert.equal(t.status(A), "held");
  assert.ok(t.objects.has(`shares/${A}`));
});

test("deleted links with open reports aren't purged", async () => {
  const t = setup([{ id: A, status: "deleted", expires_at: NOW - DELETED_KEEP_MS - 1 }]);
  await report(t, `UPDATE shares SET reports = 1 WHERE id = '${A}'`);
  await cleanupShares(t.bucket, t.db, t.cursor, NOW);
  assert.deepEqual(t.ids(), [A]);
});

test("more than 1000 expired images are deleted in chunks", async () => {
  const seeds: Seed[] = [];
  const keys: Record<string, Date> = {};
  for (let i = 0; i < 1500; i++) {
    const id = `e${i.toString(36).padStart(7, "a")}`.replace(/[01lo]/g, "z").slice(0, 8);
    if (seeds.some((seed) => seed.id === id)) continue;
    seeds.push({ id, status: "live", expires_at: NOW - 1 });
    keys[`shares/${id}`] = OLD;
  }
  const t = setup(seeds, keys);
  await cleanupShares(t.bucket, t.db, t.cursor, NOW);
  assert.equal([...t.objects.keys()].length, 0);
});

test("a live link with an open child-safety report keeps its image past expiry and during orphan sweeps", async () => {
  const harness = setup([{ id: A, status: "live", expires_at: NOW - 1 }], { [`shares/${A}`]: OLD });
  await report(
    harness,
    `INSERT INTO share_reports (id, share_id, created_at, reason, reporter) VALUES ('r2', '${A}', ${NOW - 5}, 'child-safety', 'k2')`
  );
  const result = await cleanupShares(harness.bucket, harness.db, harness.cursor, NOW);
  assert.equal(result.expired, 0);
  assert.equal(result.orphans, 0);
  assert.equal(harness.status(A), "live");
  assert.ok(harness.objects.has(`shares/${A}`));
});

test("every image of a split link goes when it expires", async () => {
  const t = setup(
    [
      { id: A, status: "live", expires_at: NOW - 1, parts: 3 },
      { id: B, status: "live", parts: 2 },
    ],
    {
      [`shares/${A}`]: new Date(NOW),
      [`shares/${A}/2`]: new Date(NOW),
      [`shares/${A}/3`]: new Date(NOW),
      [`shares/${B}`]: new Date(NOW),
      [`shares/${B}/2`]: new Date(NOW),
    }
  );
  await cleanupShares(t.bucket, t.db, t.cursor, NOW);
  assert.deepEqual([...t.objects.keys()].sort(), [`shares/${B}`, `shares/${B}/2`]);
});

test("the sweep removes leftover parts of links that aren't up", async () => {
  const t = setup([{ id: A, status: "live", parts: 2 }], {
    [`shares/${A}`]: undefined,
    [`shares/${A}/2`]: undefined,
    [`shares/${B}/2`]: undefined,
    [`shares/${B}/3`]: undefined,
    [`shares/${C}/99`]: undefined,
  });
  const result = await cleanupShares(t.bucket, t.db, t.cursor, NOW);
  assert.equal(result.orphans, 2);
  assert.deepEqual([...t.objects.keys()].sort(), [`shares/${A}`, `shares/${A}/2`, `shares/${C}/99`].sort());
});

const idFor = (prefix: string, index: number) => {
  const alphabet = "abcdefghijkmnpqrstuvwxyz23456789";
  return `${prefix}${alphabet[Math.floor(index / 1024) % 32]}${alphabet[Math.floor(index / 32) % 32]}${alphabet[index % 32]}`;
};

test("preserved/ orphan sweep deletes unreferenced old keys and keeps fresh uploads and active preserved rows", async () => {
  const E = "eeeeeeee";
  const F = "ffffffff";
  const t = setup(
    [
      { id: A, status: "removed", removed_at: NOW - 1000, preserved: 1, parts: 2 },
      { id: B, status: "removed", removed_at: NOW - 1000, preserved: 0 },
      { id: C, status: "live", preserved: 1 },
    ],
    {
      [`preserved/${A}`]: OLD,
      [`preserved/${A}/2`]: OLD,
      [`preserved/${B}`]: OLD,
      [`preserved/${C}`]: OLD,
      [`preserved/${D}`]: OLD,
      [`preserved/${D}/2`]: OLD,
      [`preserved/${E}`]: new Date(NOW - SWEEP_GRACE_MS + 1000),
      [`preserved/${F}/99`]: OLD,
    }
  );
  const result = await cleanupShares(t.bucket, t.db, t.cursor, NOW);
  assert.equal(result.orphans, 4);
  assert.deepEqual(
    [...t.objects.keys()].sort(),
    [`preserved/${A}`, `preserved/${A}/2`, `preserved/${E}`, `preserved/${F}/99`].sort()
  );
});

test("mid-sweep budget exhaustion persists share-cleanup:after and preserved-cleanup:after cursors and resumes cleanly", async () => {
  const shareIds = Array.from({ length: BATCH + 5 }, (_, i) => idFor("saaaa", i));
  const preservedIds = Array.from({ length: BATCH + 5 }, (_, i) => idFor("paaaa", i));
  const keys: Record<string, Date> = {};
  for (const id of shareIds) keys[`shares/${id}`] = OLD;
  for (const id of preservedIds) keys[`preserved/${id}`] = OLD;
  const t = setup([], keys);

  // Give enough budget for the 5 D1 phases (5, including RECONCILE_SITE_STATS_SQL) + 1 page of shares/ (5) = 10.
  const firstBudget = new SubrequestBudget(10);
  const first = await cleanupShares(t.bucket, t.db, t.cursor, NOW, firstBudget);
  assert.equal(first.orphans, BATCH);
  assert.equal(t.kv.get(SWEEP_CURSOR_KEY), `shares/${[...shareIds].sort()[BATCH - 1]}`);
  assert.equal(t.kv.has(PRESERVED_SWEEP_CURSOR_KEY), false);

  // Second run finishes remaining 5 shares/ orphans (5 subrequests: get, list, d1, delete, delete cursor)
  // and scans 1 page of preserved/ (5 subrequests) after the 5 D1 phases (5) = 15.
  const secondBudget = new SubrequestBudget(15);
  const second = await cleanupShares(t.bucket, t.db, t.cursor, NOW, secondBudget);
  assert.equal(second.orphans, 5 + BATCH);
  assert.equal(t.kv.has(SWEEP_CURSOR_KEY), false);
  assert.equal(t.kv.get(PRESERVED_SWEEP_CURSOR_KEY), `preserved/${[...preservedIds].sort()[BATCH - 1]}`);

  // Third run clears the remaining 5 preserved/ orphans and clears its cursor.
  const thirdBudget = new SubrequestBudget(20);
  const third = await cleanupShares(t.bucket, t.db, t.cursor, NOW, thirdBudget);
  assert.equal(third.orphans, 5);
  assert.equal(t.kv.has(PRESERVED_SWEEP_CURSOR_KEY), false);
  assert.equal(t.objects.size, 0);
});

test("worst-case nightly cron stays at or below 45 subrequests and guarantees thumbnail cleanup runs", async () => {
  const seeds: Seed[] = [];
  const shareObjects = new Map<string, Date>();
  const cutoff = NOW - SHARE_UPLOAD_WINDOW_MS - SWEEP_GRACE_MS;

  // 1,000 expired 20-part shares, 1,000 abandoned 20-part shares, 1,000 purged preserved 20-part shares.
  for (let i = 0; i < 1000; i++) {
    const expId = idFor("eaaaa", i);
    seeds.push({ id: expId, status: "live", expires_at: NOW - 1, parts: SHARE_MAX_PARTS });
    const abId = idFor("baaaa", i);
    seeds.push({ id: abId, status: "pending", created_at: cutoff - 1, parts: SHARE_MAX_PARTS });
    const prId = idFor("raaaa", i);
    seeds.push({ id: prId, status: "removed", removed_at: NOW - REMOVED_KEEP_MS - 1, preserved: 1, parts: SHARE_MAX_PARTS });
  }
  // Full orphan pages in shares/ and preserved/ (2,500 keys each).
  for (let i = 0; i < 2500; i++) {
    shareObjects.set(`shares/${idFor("osaaa", i)}`, OLD);
    shareObjects.set(`preserved/${idFor("opaaa", i)}`, OLD);
  }

  const t = setup(seeds);
  // Add exports, share_site_stats, and daily_quotas tables for full nightly cleanup.
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec(
    [
      "0001_accounts.sql",
      "0002_export_history.sql",
      "0003_thumbnails.sql",
      "0007_share_pages.sql",
      "0012_share_parts.sql",
      "0013_query_indexes.sql",
      "0014_share_site_stats.sql",
      "0015_daily_quotas.sql",
    ]
      .map((name) => readFileSync(new URL(`../migrations/${name}`, import.meta.url), "utf8"))
      .join("\n")
  );
  sqlite
    .prepare("INSERT INTO daily_quotas (prefix, day, bucket_type, bucket_id, count) VALUES ('exp', '2026-11-01', 'site', '', 5)")
    .run();
  const insert = sqlite.prepare(
    `INSERT INTO shares (id, user_id, created_at, expires_at, status, platform, source_url, title, alt_text, removed_at, preserved, parts)
     VALUES (?, 'u1', ?, ?, ?, 'x', 'https://x.com/a/status/1', 't', 'alt', ?, ?, ?)`
  );
  for (const seed of seeds) {
    insert.run(
      seed.id,
      seed.created_at ?? NOW - 1000,
      seed.expires_at ?? NOW + SHARE_TTL_MS,
      seed.status ?? "live",
      seed.removed_at ?? null,
      seed.preserved ?? 0,
      seed.parts ?? 1
    );
  }

  let totalSubrequests = 0;
  const db = {
    prepare: (sql: string) => ({
      bind: (...values: unknown[]) => ({
        async all<T>() {
          totalSubrequests++;
          return { results: sqlite.prepare(sql).all(...(values as never[])) as T[] };
        },
      }),
    }),
  };

  const makeBucket = (map: Map<string, Date>) => ({
    async list(options: { prefix: string; startAfter?: string; limit: number }) {
      totalSubrequests++;
      const sorted = [...map.keys()]
        .filter((key) => key.startsWith(options.prefix))
        .filter((key) => options.startAfter === undefined || key > options.startAfter)
        .sort();
      const page = sorted.slice(0, options.limit);
      return {
        objects: page.map((key) => ({ key, uploaded: map.get(key)! })),
        truncated: sorted.length > options.limit,
      };
    },
    async delete(deleted: string[]) {
      totalSubrequests++;
      assert.ok(deleted.length <= 1000);
      for (const key of deleted) map.delete(key);
    },
  });

  const thumbObjects = new Map<string, Date>();
  for (let i = 0; i < THUMBNAIL_PAGE_SIZE * 6; i++) {
    thumbObjects.set(`thumbnails/u1/e${String(i).padStart(6, "0")}.jpg`, OLD);
  }

  const kv = new Map<string, string>();
  const limits = {
    get: async (key: string) => {
      totalSubrequests++;
      return kv.get(key) ?? null;
    },
    put: async (key: string, value: string) => {
      totalSubrequests++;
      kv.set(key, value);
    },
    delete: async (key: string) => {
      totalSubrequests++;
      kv.delete(key);
    },
  };

  const logs: string[] = [];
  const outcome = await runNightlyCleanup(
    {
      DB: db,
      SHARES: makeBucket(shareObjects),
      THUMBNAILS: makeBucket(thumbObjects),
      LIMITS: limits,
    },
    NOW,
    {
      log: (...args: unknown[]) => logs.push(args.join(" ")),
      error: (...args: unknown[]) => {
        throw new Error(`Unexpected cron error: ${args.join(" ")}`);
      },
    }
  );

  // Confirm bounded batches (ROW_BATCH = 50), subrequest ceiling <= 45, thumbnail sweep ran, and daily quotas pruned.
  assert.equal(outcome.shares?.expired, ROW_BATCH);
  assert.equal(outcome.shares?.abandoned, ROW_BATCH);
  assert.equal(outcome.shares?.purged, ROW_BATCH);
  assert.ok(outcome.thumbnails && outcome.thumbnails.scanned >= THUMBNAIL_PAGE_SIZE);
  assert.ok(outcome.thumbnails.deleted >= THUMBNAIL_PAGE_SIZE);
  assert.equal(outcome.dailyQuotas?.pruned, 1);
  assert.ok(kv.has(THUMBNAIL_CURSOR_KEY));
  assert.ok(totalSubrequests <= CRON_SUBREQUEST_LIMIT, `Expected <= ${CRON_SUBREQUEST_LIMIT}, got ${totalSubrequests}`);
  assert.equal(outcome.subrequests, totalSubrequests);
  assert.equal(outcome.remaining, CRON_SUBREQUEST_LIMIT - totalSubrequests);
  assert.equal(logs.length, 3);
  assert.match(logs[0], /"subrequests":\d+,"remaining":\d+/);
  assert.match(logs[1], /"subrequests":\d+,"remaining":\d+/);
  assert.match(logs[2], /"subrequests":\d+,"remaining":\d+/);
  // Keep unused harness reference clean.
  assert.ok(t.objects.size === 0);
});

test("cleanupShares reconciles share_site_stats after expiring, abandoning, and purging rows", async () => {
  const cutoff = NOW - SHARE_UPLOAD_WINDOW_MS - SWEEP_GRACE_MS;
  const t = setup([
    // Expires this run: should not be counted after cleanup.
    { id: A, status: "live", expires_at: NOW - 1, bytes: 300_000 },
    // Abandoned this run: should not be counted after cleanup.
    { id: B, status: "pending", created_at: cutoff - 1000, parts: 4 },
    // Still live: 120 KB counted.
    { id: C, status: "live", created_at: NOW - 1000, bytes: 120_000 },
    // Still pending (fresh): 2 * 5 MiB reserved.
    { id: D, status: "pending", created_at: NOW - 500, parts: 2 },
    // Preserved removed share kept within window: 450 KB stays counted.
    { id: "eeeeeeee", status: "removed", created_at: NOW - 5000, removed_at: NOW - REMOVED_KEEP_MS + 1000, preserved: 1, bytes: 450_000 },
    // Preserved removed share past window: purged, no longer counted.
    { id: "ffffffff", status: "removed", created_at: NOW - 999_999_999, removed_at: NOW - REMOVED_KEEP_MS - 1000, preserved: 1, bytes: 999_000 },
  ]);
  // Introduce artificial drift in share_site_stats.
  t.sqlite.prepare("UPDATE share_site_stats SET day_start = 0, site_today = 999, stored_bytes = 123456789 WHERE id = 1").run();

  await cleanupShares(t.bucket, t.db, t.cursor, NOW);
  const stats = t.siteStats();
  assert.equal(stats.day_start, startOfUtcDay(NOW));
  assert.equal(stats.stored_bytes, 120_000 + SHARE_MAX_BYTES * 2 + 450_000);
  // Rows created on NOW's UTC day: A, B (03:07 UTC), C, D, eeeeeeee (ffffffff was created earlier).
  assert.equal(stats.site_today, 5);
});

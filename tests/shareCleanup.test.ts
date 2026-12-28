import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { DatabaseSync } from "node:sqlite";

import {
  BATCH,
  cleanupShares,
  SWEEP_CURSOR_KEY,
  SWEEP_GRACE_MS,
  SWEEP_PAGES,
} from "../src/server/shareCleanup.ts";
import {
  DELETED_KEEP_MS,
  READ_SITE_STATS_SQL,
  REMOVED_KEEP_MS,
  SHARE_MAX_BYTES,
  SHARE_TTL_MS,
  SHARE_UPLOAD_WINDOW_MS,
  type SiteStatsRow,
} from "../src/server/sharesCore.ts";
import { startOfUtcDay } from "../src/lib/time.ts";

const NOW = Date.UTC(2026, 11, 1, 4, 17);
const OLD = new Date(NOW - 2 * SWEEP_GRACE_MS);
const MIGRATION = ["0007_share_pages.sql", "0012_share_parts.sql", "0013_share_site_stats.sql"]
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
  const ids = () => (sqlite.prepare("SELECT id FROM shares ORDER BY id").all() as { id: string }[]).map((row) => row.id);
  const siteStats = () => sqlite.prepare(READ_SITE_STATS_SQL).get() as unknown as SiteStatsRow;
  return { db, sqlite, bucket, cursor, objects, kv, status, ids, siteStats };
};

const ID_A = "aaaaaaaa";
const ID_B = "bbbbbbbb";
const ID_C = "cccccccc";
const ID_D = "dddddddd";

test("live and held links past expiry become expired and lose their image", async () => {
  const harness = setup(
    [
      { id: ID_A, status: "live", expires_at: NOW - 1 },
      { id: ID_B, status: "held", expires_at: NOW },
      { id: ID_C, status: "live", expires_at: NOW + 1 },
    ],
    { [`shares/${ID_A}`]: undefined, [`shares/${ID_B}`]: undefined, [`shares/${ID_C}`]: undefined }
  );
  const result = await cleanupShares(harness.bucket, harness.db, harness.cursor, NOW);
  assert.equal(result.expired, 2);
  assert.equal(harness.status(ID_A), "expired");
  assert.equal(harness.status(ID_B), "expired");
  assert.equal(harness.status(ID_C), "live");
  assert.deepEqual([...harness.objects.keys()], [`shares/${ID_C}`]);
});

test("stale pending and uploading links are deleted, newer ones left alone", async () => {
  const cutoff = NOW - SHARE_UPLOAD_WINDOW_MS - SWEEP_GRACE_MS;
  const harness = setup(
    [
      { id: ID_A, status: "pending", created_at: cutoff },
      { id: ID_B, status: "uploading", created_at: cutoff - 5000 },
      { id: ID_C, status: "pending", created_at: cutoff + 1 },
      { id: ID_D, status: "uploading", created_at: NOW - 1000 },
    ],
    {
      [`shares/${ID_A}`]: new Date(NOW),
      [`shares/${ID_B}`]: new Date(NOW),
      [`shares/${ID_C}`]: new Date(NOW),
      [`shares/${ID_D}`]: new Date(NOW),
    }
  );
  const result = await cleanupShares(harness.bucket, harness.db, harness.cursor, NOW);
  assert.equal(result.abandoned, 2);
  assert.equal(harness.status(ID_A), "deleted");
  assert.equal(harness.status(ID_B), "deleted");
  assert.equal(harness.status(ID_C), "pending");
  assert.equal(harness.status(ID_D), "uploading");
  assert.deepEqual([...harness.objects.keys()].sort(), [`shares/${ID_C}`, `shares/${ID_D}`]);
});

test("expired and deleted rows are purged DELETED_KEEP_MS after expiry", async () => {
  const harness = setup([
    { id: ID_A, status: "expired", expires_at: NOW - DELETED_KEEP_MS },
    { id: ID_B, status: "deleted", expires_at: NOW - DELETED_KEEP_MS - 1 },
    { id: ID_C, status: "expired", expires_at: NOW - DELETED_KEEP_MS + 1 },
    { id: ID_D, status: "deleted", expires_at: NOW - 1000 },
  ]);
  const result = await cleanupShares(harness.bucket, harness.db, harness.cursor, NOW);
  assert.equal(result.purged, 2);
  assert.deepEqual(harness.ids(), [ID_C, ID_D]);
});

test("a link that expires this run is kept for the purge window", async () => {
  const harness = setup([{ id: ID_A, status: "live", expires_at: NOW - 1 }]);
  const result = await cleanupShares(harness.bucket, harness.db, harness.cursor, NOW);
  assert.deepEqual(result, { expired: 1, abandoned: 0, purged: 0, orphans: 0 });
  assert.deepEqual(harness.ids(), [ID_A]);
});

test("removed rows are purged only after REMOVED_KEEP_MS, and preserved images go then", async () => {
  const harness = setup(
    [
      { id: ID_A, status: "removed", removed_at: NOW - REMOVED_KEEP_MS, preserved: 1 },
      { id: ID_B, status: "removed", removed_at: NOW - REMOVED_KEEP_MS + 1, preserved: 1 },
      { id: ID_C, status: "removed", removed_at: NOW - REMOVED_KEEP_MS - 1000, preserved: 0 },
      { id: ID_D, status: "removed", removed_at: NOW - DELETED_KEEP_MS - 1000, preserved: 0 },
    ],
    { [`preserved/${ID_A}`]: undefined, [`preserved/${ID_B}`]: undefined, [`preserved/${ID_C}`]: undefined }
  );
  const result = await cleanupShares(harness.bucket, harness.db, harness.cursor, NOW);
  assert.equal(result.purged, 2);
  assert.deepEqual(harness.ids(), [ID_B, ID_D]);
  assert.deepEqual([...harness.objects.keys()].sort(), [`preserved/${ID_B}`, `preserved/${ID_C}`]);
});

test("orphan sweep deletes old unreferenced images, keeps fresh and live ones", async () => {
  const idE = "eeeeeeee";
  const idF = "ffffffff";
  const harness = setup([{ id: ID_A, status: "live" }, { id: ID_B, status: "held" }, { id: idF, status: "expired", expires_at: NOW - 1000 }], {
    [`shares/${ID_A}`]: undefined,
    [`shares/${ID_B}`]: undefined,
    [`shares/${ID_C}`]: undefined,
    [`shares/${ID_D}`]: new Date(NOW - SWEEP_GRACE_MS + 1000),
    [`shares/${idE}`]: new Date(NOW - SWEEP_GRACE_MS),
    [`shares/${idF}`]: undefined,
    "shares/not-an-id": undefined,
    "shares/AAAAAAAA": undefined,
    "other/cccccccc": undefined,
  });
  const result = await cleanupShares(harness.bucket, harness.db, harness.cursor, NOW);
  assert.equal(result.orphans, 3);
  assert.deepEqual(
    [...harness.objects.keys()].sort(),
    [`shares/${ID_A}`, `shares/${ID_B}`, `shares/${ID_D}`, "other/cccccccc", "shares/AAAAAAAA", "shares/not-an-id"].sort()
  );
});

test("an image whose live row has already expired is an orphan", async () => {
  const harness = setup([{ id: ID_A, status: "live", expires_at: NOW + 5 }, { id: ID_B, status: "live", expires_at: NOW + 10 }], {
    [`shares/${ID_A}`]: undefined,
    [`shares/${ID_B}`]: undefined,
  });
  // The step 1 update runs first, so an expired row never reaches the sweep as live.
  const result = await cleanupShares(harness.bucket, harness.db, harness.cursor, NOW + 7);
  assert.equal(result.expired, 1);
  assert.deepEqual([...harness.objects.keys()], [`shares/${ID_B}`]);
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
  const harness = setup([], keys);

  const first = await cleanupShares(harness.bucket, harness.db, harness.cursor, NOW);
  assert.equal(first.orphans, SWEEP_PAGES * BATCH);
  assert.equal(harness.kv.get(SWEEP_CURSOR_KEY), `shares/${[...names].sort()[SWEEP_PAGES * BATCH - 1]}`);
  assert.equal(harness.objects.size, 5);

  const second = await cleanupShares(harness.bucket, harness.db, harness.cursor, NOW);
  assert.equal(second.orphans, 5);
  assert.equal(harness.kv.has(SWEEP_CURSOR_KEY), false);
  assert.equal(harness.objects.size, 0);
});

test("works without a cursor store and with an empty bucket", async () => {
  const harness = setup([{ id: ID_A, status: "live" }], { [`shares/${ID_B}`]: undefined });
  const result = await cleanupShares(harness.bucket, harness.db, null, NOW);
  assert.deepEqual(result, { expired: 0, abandoned: 0, purged: 0, orphans: 1 });
  const empty = setup([]);
  assert.deepEqual(await cleanupShares(empty.bucket, empty.db, empty.cursor, NOW), {
    expired: 0,
    abandoned: 0,
    purged: 0,
    orphans: 0,
  });
});

const report = (harness: ReturnType<typeof setup>, sql: string) => (harness.db.prepare(sql).bind().all());

test("a held link with an open child-safety report keeps its image past expiry", async () => {
  const harness = setup([{ id: ID_A, status: "held", expires_at: NOW - 1 }], { [`shares/${ID_A}`]: OLD });
  await report(
    harness,
    `INSERT INTO share_reports (id, share_id, created_at, reason, reporter) VALUES ('r1', '${ID_A}', ${NOW - 5}, 'child-safety', 'k1')`
  );
  const result = await cleanupShares(harness.bucket, harness.db, harness.cursor, NOW);
  assert.equal(result.expired, 0);
  assert.equal(harness.status(ID_A), "held");
  assert.ok(harness.objects.has(`shares/${ID_A}`));
});

test("deleted links with open reports aren't purged", async () => {
  const harness = setup([{ id: ID_A, status: "deleted", expires_at: NOW - DELETED_KEEP_MS - 1 }]);
  await report(harness, `UPDATE shares SET reports = 1 WHERE id = '${ID_A}'`);
  await cleanupShares(harness.bucket, harness.db, harness.cursor, NOW);
  assert.deepEqual(harness.ids(), [ID_A]);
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
  const harness = setup(seeds, keys);
  await cleanupShares(harness.bucket, harness.db, harness.cursor, NOW);
  assert.equal([...harness.objects.keys()].length, 0);
});

test("a live link with an open child-safety report keeps its image past expiry and during orphan sweeps", async () => {
  const harness = setup([{ id: ID_A, status: "live", expires_at: NOW - 1 }], { [`shares/${ID_A}`]: OLD });
  await report(
    harness,
    `INSERT INTO share_reports (id, share_id, created_at, reason, reporter) VALUES ('r2', '${ID_A}', ${NOW - 5}, 'child-safety', 'k2')`
  );
  const result = await cleanupShares(harness.bucket, harness.db, harness.cursor, NOW);
  assert.equal(result.expired, 0);
  assert.equal(result.orphans, 0);
  assert.equal(harness.status(ID_A), "live");
  assert.ok(harness.objects.has(`shares/${ID_A}`));
});

test("every image of a split link goes when it expires", async () => {
  const harness = setup(
    [
      { id: ID_A, status: "live", expires_at: NOW - 1, parts: 3 },
      { id: ID_B, status: "live", parts: 2 },
    ],
    {
      [`shares/${ID_A}`]: new Date(NOW),
      [`shares/${ID_A}/2`]: new Date(NOW),
      [`shares/${ID_A}/3`]: new Date(NOW),
      [`shares/${ID_B}`]: new Date(NOW),
      [`shares/${ID_B}/2`]: new Date(NOW),
    }
  );
  await cleanupShares(harness.bucket, harness.db, harness.cursor, NOW);
  assert.deepEqual([...harness.objects.keys()].sort(), [`shares/${ID_B}`, `shares/${ID_B}/2`]);
});

test("the sweep removes leftover parts of links that aren't up", async () => {
  const harness = setup([{ id: ID_A, status: "live", parts: 2 }], {
    [`shares/${ID_A}`]: undefined,
    [`shares/${ID_A}/2`]: undefined,
    [`shares/${ID_B}/2`]: undefined,
    [`shares/${ID_B}/3`]: undefined,
    [`shares/${ID_C}/99`]: undefined,
  });
  const result = await cleanupShares(harness.bucket, harness.db, harness.cursor, NOW);
  assert.equal(result.orphans, 2);
  assert.deepEqual([...harness.objects.keys()].sort(), [`shares/${ID_A}`, `shares/${ID_A}/2`, `shares/${ID_C}/99`].sort());
});

test("cleanupShares reconciles share_site_stats after expiring, abandoning, and purging rows", async () => {
  const cutoff = NOW - SHARE_UPLOAD_WINDOW_MS - SWEEP_GRACE_MS;
  const harness = setup([
    // Expires this run: should not be counted after cleanup.
    { id: ID_A, status: "live", expires_at: NOW - 1, bytes: 300_000 },
    // Abandoned this run: should not be counted after cleanup.
    { id: ID_B, status: "pending", created_at: cutoff - 1000, parts: 4 },
    // Still live: 120 KB counted.
    { id: ID_C, status: "live", created_at: NOW - 1000, bytes: 120_000 },
    // Still pending (fresh): 2 * 5 MiB reserved.
    { id: ID_D, status: "pending", created_at: NOW - 500, parts: 2 },
    // Preserved removed share kept within window: 450 KB stays counted.
    { id: "eeeeeeee", status: "removed", created_at: NOW - 5000, removed_at: NOW - REMOVED_KEEP_MS + 1000, preserved: 1, bytes: 450_000 },
    // Preserved removed share past window: purged, no longer counted.
    { id: "ffffffff", status: "removed", created_at: NOW - 999_999_999, removed_at: NOW - REMOVED_KEEP_MS - 1000, preserved: 1, bytes: 999_000 },
  ]);
  // Introduce artificial drift in share_site_stats.
  harness.sqlite.prepare("UPDATE share_site_stats SET day_start = 0, site_today = 999, stored_bytes = 123456789 WHERE id = 1").run();

  await cleanupShares(harness.bucket, harness.db, harness.cursor, NOW);
  const stats = harness.siteStats();
  assert.equal(stats.day_start, startOfUtcDay(NOW));
  assert.equal(stats.stored_bytes, 120_000 + SHARE_MAX_BYTES * 2 + 450_000);
  // Rows created on NOW's UTC day: A, B (03:07 UTC), C, D, eeeeeeee (ffffffff was created earlier).
  assert.equal(stats.site_today, 5);
});

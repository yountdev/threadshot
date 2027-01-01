import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { DatabaseSync } from "node:sqlite";

import {
  CRON_SUBREQUEST_LIMIT,
  SubrequestBudget,
  THUMBNAIL_RESERVED_SUBREQUESTS,
} from "../src/server/cleanupBudget.ts";
import {
  type AdminBoundStatement,
  type AdminDb,
  quarantineShareImages,
  runAdminActionCore,
  shouldQuarantineReport,
  type ShareStore,
} from "../src/server/shareAdminCore.ts";
import {
  BACKFILL_SUBREQUEST_LIMIT,
  cleanupShares,
  ROW_BATCH,
  type ShareCleanupBucket,
  SWEEP_GRACE_MS,
} from "../src/server/shareCleanup.ts";
import { DAY_MS } from "../src/lib/time.ts";
import { heldKey, preservedKey, SHARE_MAX_PARTS, shareKey, SHARE_TTL_MS } from "../src/server/sharesCore.ts";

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

interface StoredEntry {
  bytes: Uint8Array<ArrayBuffer>;
  contentType: string;
  uploaded: Date;
  md5?: ArrayBuffer;
}

const textBytes = (value: string): Uint8Array<ArrayBuffer> => {
  const encoded = new TextEncoder().encode(value);
  const copy = new Uint8Array(new ArrayBuffer(encoded.byteLength));
  copy.set(encoded);
  return copy;
};

const setup = () => {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec(MIGRATION);

  const db: AdminDb & {
    prepare(sql: string): {
      bind(...values: unknown[]): AdminBoundStatement & {
        all<T>(): Promise<{ results: T[] }>;
      };
    };
  } = {
    prepare: (sql: string) => ({
      bind: (...values: unknown[]) => ({
        async first<T>() {
          return (sqlite.prepare(sql).get(...(values as never[])) as T | undefined) ?? null;
        },
        async run() {
          sqlite.prepare(sql).run(...(values as never[]));
          return {};
        },
        async all<T>() {
          return { results: sqlite.prepare(sql).all(...(values as never[])) as T[] };
        },
        _sql: sql,
        _values: values,
      }),
    }),
    async batch<T>(statements: AdminBoundStatement[]) {
      const results: { results: T[]; meta?: { changes: number } }[] = [];
      for (const stmt of statements) {
        const internal = stmt as unknown as { _sql: string; _values: unknown[] };
        const prepared = sqlite.prepare(internal._sql);
        if (/\bRETURNING\b/i.test(internal._sql) || /^\s*SELECT\b/i.test(internal._sql)) {
          results.push({ results: prepared.all(...(internal._values as never[])) as T[] });
        } else {
          const info = prepared.run(...(internal._values as never[]));
          results.push({ results: [], meta: { changes: Number(info.changes) } });
        }
      }
      return results;
    },
  };

  const objects = new Map<string, StoredEntry>();
  const putObject = (key: string, data: string, uploaded = OLD, contentType = "image/png") => {
    objects.set(key, { bytes: textBytes(data), contentType, uploaded });
  };
  const calls = { head: 0, get: 0, put: 0, list: 0 };

  const store: ShareStore & ShareCleanupBucket = {
    async head(key: string) {
      calls.head++;
      const entry = objects.get(key);
      if (!entry) return null;
      return { httpMetadata: { contentType: entry.contentType }, checksums: entry.md5 ? { md5: entry.md5 } : undefined };
    },
    async get(key: string) {
      calls.get++;
      const entry = objects.get(key);
      if (!entry) return null;
      return {
        body: entry.bytes,
        httpMetadata: { contentType: entry.contentType },
        checksums: entry.md5 ? { md5: entry.md5 } : undefined,
      };
    },
    async put(key: string, value: ArrayBuffer | Uint8Array, options?: { httpMetadata?: { contentType?: string } }) {
      calls.put++;
      const raw = value instanceof Uint8Array ? value : new Uint8Array(value);
      const copy = new Uint8Array(new ArrayBuffer(raw.byteLength));
      copy.set(raw);
      objects.set(key, {
        bytes: copy,
        contentType: options?.httpMetadata?.contentType ?? "image/png",
        uploaded: new Date(NOW),
      });
    },
    async delete(keys: string | string[]) {
      for (const key of Array.isArray(keys) ? keys : [keys]) {
        objects.delete(key);
      }
    },
    async list(options: { prefix: string; startAfter?: string; limit: number }) {
      calls.list++;
      const sorted = [...objects.keys()]
        .filter((key) => key.startsWith(options.prefix))
        .filter((key) => options.startAfter === undefined || key > options.startAfter)
        .sort();
      const page = sorted.slice(0, options.limit);
      return {
        objects: page.map((key) => ({ key, uploaded: objects.get(key)!.uploaded })),
        truncated: sorted.length > options.limit,
      };
    },
  };

  const seedShare = (opts: {
    id: string;
    status?: string;
    expires_at?: number;
    parts?: number;
    reports?: number;
    user_id?: string;
    quarantined?: number;
  }) => {
    sqlite
      .prepare(
        `INSERT INTO shares (id, user_id, created_at, expires_at, status, platform, source_url, title, alt_text, parts, reports, quarantined)
         VALUES (?, ?, ?, ?, ?, 'x', 'https://x.com/a/status/1', 't', 'alt', ?, ?, ?)`
      )
      .run(
        opts.id,
        opts.user_id ?? "u1",
        NOW - 1000,
        opts.expires_at ?? NOW + SHARE_TTL_MS,
        opts.status ?? "live",
        opts.parts ?? 1,
        opts.reports ?? 0,
        opts.quarantined ?? 0
      );
  };

  const seedReport = (id: string, shareId: string, reason = "child-safety", resolvedAt: number | null = null) => {
    sqlite
      .prepare(
        `INSERT INTO share_reports (id, share_id, created_at, reason, reporter, resolved_at)
         VALUES (?, ?, ?, ?, ?, ?)`
      )
      .run(id, shareId, NOW - 500, reason, `rep-${id}`, resolvedAt);
  };

  const readText = (key: string) => {
    const entry = objects.get(key);
    return entry ? new TextDecoder().decode(entry.bytes) : null;
  };

  const getShare = (id: string) => {
    const row = sqlite.prepare("SELECT status, preserved, reports, quarantined FROM shares WHERE id = ?").get(id) as
      | { status: string; preserved: number; reports: number; quarantined: number }
      | undefined;
    return row ? { ...row } : undefined;
  };

  return { sqlite, db, store, objects, calls, putObject, seedShare, seedReport, readText, getShare };
};

const A = "aaaaaaaa";
const B = "bbbbbbbb";

test("report-time quarantine copies single-part and multi-part shares into held/", async () => {
  const t = setup();
  t.putObject(shareKey(A, 1), "single-img", OLD, "image/jpeg");
  t.putObject(shareKey(B, 1), "part-1", OLD, "image/png");
  t.putObject(shareKey(B, 2), "part-2", OLD, "image/png");
  t.putObject(shareKey(B, 3), "part-3", OLD, "image/png");

  assert.equal(await quarantineShareImages(t.store, A, 1), true);
  assert.equal(await quarantineShareImages(t.store, B, 3), true);

  assert.equal(t.readText(heldKey(A, 1)), "single-img");
  assert.equal(t.objects.get(heldKey(A, 1))?.contentType, "image/jpeg");
  assert.equal(t.readText(heldKey(B, 1)), "part-1");
  assert.equal(t.readText(heldKey(B, 2)), "part-2");
  assert.equal(t.readText(heldKey(B, 3)), "part-3");
});

test("post-day-32 remove-csam preserves all parts from held/ even after shares/ is deleted by R2 lifecycle", async () => {
  const t = setup();
  const afterDay32 = NOW + 35 * DAY_MS;
  t.seedShare({ id: A, status: "held", expires_at: NOW + 30 * DAY_MS, parts: 2, reports: 1 });
  t.seedReport("r1", A, "child-safety");
  t.putObject(shareKey(A, 1), "img-1");
  t.putObject(shareKey(A, 2), "img-2");
  await quarantineShareImages(t.store, A, 2);

  // Simulate the 32-day R2 lifecycle rule deleting shares/ objects.
  await t.store.delete([shareKey(A, 1), shareKey(A, 2)]);
  assert.equal(t.objects.has(shareKey(A, 1)), false);
  assert.equal(t.objects.has(shareKey(A, 2)), false);

  const res = await runAdminActionCore(t.db, t.store, A, "remove-csam", afterDay32);
  assert.equal(res.ok, true);
  if (res.ok) {
    assert.match(res.message, /image preserved/);
  }
  assert.equal(t.readText(preservedKey(A, 1)), "img-1");
  assert.equal(t.readText(preservedKey(A, 2)), "img-2");
  assert.equal(t.objects.has(heldKey(A, 1)), false);
  assert.equal(t.objects.has(heldKey(A, 2)), false);
  assert.deepEqual(t.getShare(A), { status: "removed", preserved: 1, reports: 0, quarantined: 0 });
});

test("dismiss and remove delete held/ copies from R2", async () => {
  const t = setup();
  t.seedShare({ id: A, status: "held", parts: 2, reports: 1, quarantined: 1 });
  t.seedReport("r1", A, "child-safety");
  t.putObject(shareKey(A, 1), "a1");
  t.putObject(shareKey(A, 2), "a2");
  t.putObject(heldKey(A, 1), "a1");
  t.putObject(heldKey(A, 2), "a2");

  const dismissRes = await runAdminActionCore(t.db, t.store, A, "dismiss", NOW);
  assert.equal(dismissRes.ok, true);
  assert.equal(t.objects.has(heldKey(A, 1)), false);
  assert.equal(t.objects.has(heldKey(A, 2)), false);
  assert.equal(t.objects.has(shareKey(A, 1)), true);
  assert.equal(t.getShare(A)?.quarantined, 0);

  t.seedShare({ id: B, status: "held", parts: 2, reports: 1 });
  t.seedReport("r2", B, "child-safety");
  t.putObject(shareKey(B, 1), "b1");
  t.putObject(shareKey(B, 2), "b2");
  t.putObject(heldKey(B, 1), "b1");
  t.putObject(heldKey(B, 2), "b2");

  const removeRes = await runAdminActionCore(t.db, t.store, B, "remove", NOW);
  assert.equal(removeRes.ok, true);
  assert.equal(t.objects.has(shareKey(B, 1)), false);
  assert.equal(t.objects.has(shareKey(B, 2)), false);
  assert.equal(t.objects.has(heldKey(B, 1)), false);
  assert.equal(t.objects.has(heldKey(B, 2)), false);
});

test("restore expires past-expiry shares and re-copies missing shares/ from held/ for unexpired shares", async () => {
  const t = setup();
  // Unexpired held share whose shares/ copy is missing -> restored and re-copied from held/.
  t.seedShare({ id: A, status: "held", expires_at: NOW + DAY_MS, parts: 2, reports: 1, quarantined: 1 });
  t.seedReport("r1", A, "child-safety");
  t.putObject(heldKey(A, 1), "restored-1");
  t.putObject(heldKey(A, 2), "restored-2");

  const okRes = await runAdminActionCore(t.db, t.store, A, "restore", NOW);
  assert.equal(okRes.ok, true);
  assert.deepEqual(t.getShare(A), { status: "live", preserved: 0, reports: 0, quarantined: 0 });
  assert.equal(t.readText(shareKey(A, 1)), "restored-1");
  assert.equal(t.readText(shareKey(A, 2)), "restored-2");
  assert.equal(t.objects.has(heldKey(A, 1)), false);
  assert.equal(t.objects.has(heldKey(A, 2)), false);

  // Past-expiry held share -> rejected (409), marked expired, reports closed, held/ deleted.
  t.seedShare({ id: B, status: "held", expires_at: NOW - 1, parts: 1, reports: 1, quarantined: 1 });
  t.seedReport("r2", B, "child-safety");
  t.putObject(heldKey(B, 1), "expired-img");

  const expiredRes = await runAdminActionCore(t.db, t.store, B, "restore", NOW);
  assert.equal(expiredRes.ok, false);
  if (!expiredRes.ok) {
    assert.equal(expiredRes.status, 409);
  }
  assert.deepEqual(t.getShare(B), { status: "expired", preserved: 0, reports: 0, quarantined: 0 });
  assert.equal(t.objects.has(heldKey(B, 1)), false);
  assert.equal(t.objects.has(shareKey(B, 1)), false);
});

test("cleanupShares backfills missing held/ objects and sweeps orphaned held/ objects", async () => {
  const t = setup();
  // A has an open child-safety report but is missing held/ part 2 -> backfill copies it.
  t.seedShare({ id: A, status: "held", parts: 2, reports: 1 });
  t.seedReport("r1", A, "child-safety");
  t.putObject(shareKey(A, 1), "a1");
  t.putObject(shareKey(A, 2), "a2");
  t.putObject(heldKey(A, 1), "a1");

  // B had its child-safety report resolved -> its old held/ object is an orphan and must be swept.
  t.seedShare({ id: B, status: "live", parts: 1, reports: 0 });
  t.seedReport("r2", B, "child-safety", NOW - 100);
  t.putObject(shareKey(B, 1), "b1");
  t.putObject(heldKey(B, 1), "b1", OLD);

  // Fresh unreferenced held/ upload within grace period is kept.
  const C = "cccccccc";
  t.putObject(heldKey(C, 1), "fresh", new Date(NOW - SWEEP_GRACE_MS + 1000));

  const result = await cleanupShares(t.store, t.db, null, NOW);
  assert.equal(result.orphans, 1);
  assert.equal(t.readText(heldKey(A, 1)), "a1");
  assert.equal(t.readText(heldKey(A, 2)), "a2");
  assert.equal(t.getShare(A)?.quarantined, 1);
  assert.equal(t.objects.has(heldKey(B, 1)), false);
  assert.equal(t.objects.has(heldKey(C, 1)), true);
});

const idFor = (prefix: string, index: number) => {
  const alphabet = "abcdefghijkmnpqrstuvwxyz23456789";
  return `${prefix}${alphabet[Math.floor(index / 1024) % 32]}${alphabet[Math.floor(index / 32) % 32]}${alphabet[index % 32]}`;
};

test("repeated runs with a full batch of already-copied shares skip them and reach a new share at the end", async () => {
  const t = setup();
  // Seed a full ROW_BATCH (50) of shares that are already copied in held/
  // (e.g., pre-existing before the quarantined flag was set) plus a new share at the end.
  for (let i = 0; i < ROW_BATCH; i++) {
    const id = idFor("aaaaa", i);
    t.seedShare({ id, status: "held", parts: 1, reports: 1, quarantined: 0 });
    t.seedReport(`rc-${i}`, id, "child-safety");
    t.putObject(shareKey(id, 1), `src-${i}`);
    t.putObject(heldKey(id, 1), `held-${i}`);
  }
  const tailId = "zzzzzzzz";
  t.seedShare({ id: tailId, status: "held", parts: 1, reports: 1, quarantined: 0 });
  t.seedReport("rc-tail", tailId, "child-safety");
  t.putObject(shareKey(tailId, 1), "tail-src");

  // Run repeated nightly cleanups until the tail share is reached and copied.
  // Each run stays within BACKFILL_SUBREQUEST_LIMIT and marks newly-verified shares quarantined = 1.
  let runs = 0;
  while (t.getShare(tailId)?.quarantined !== 1 && runs < 10) {
    t.calls.head = 0;
    t.calls.get = 0;
    t.calls.put = 0;
    const budget = new SubrequestBudget(CRON_SUBREQUEST_LIMIT);
    await cleanupShares(t.store, t.db, null, NOW, budget);
    assert.ok(t.calls.head + t.calls.get + t.calls.put <= BACKFILL_SUBREQUEST_LIMIT - 1);
    runs++;
  }
  assert.ok(runs >= 2 && runs <= 7, `Expected bounded multi-run convergence, took ${runs} runs`);
  assert.equal(t.readText(heldKey(tailId, 1)), "tail-src");
  assert.equal(t.getShare(tailId)?.quarantined, 1);

  // Subsequent run spends zero R2 head/get/put calls because all shares are quarantined = 1.
  t.calls.head = 0;
  t.calls.get = 0;
  t.calls.put = 0;
  await cleanupShares(t.store, t.db, null, NOW, new SubrequestBudget(CRON_SUBREQUEST_LIMIT));
  assert.equal(t.calls.head, 0);
  assert.equal(t.calls.get, 0);
  assert.equal(t.calls.put, 0);

  // Adding another new share at the end is copied on the very next run with zero head calls
  // spent on the 51 already-quarantined shares.
  const newestId = "zzzzzzzy";
  t.seedShare({ id: newestId, status: "held", parts: 1, reports: 1, quarantined: 0 });
  t.seedReport("rc-newest", newestId, "child-safety");
  t.putObject(shareKey(newestId, 1), "newest-src");

  await cleanupShares(t.store, t.db, null, NOW, new SubrequestBudget(CRON_SUBREQUEST_LIMIT));
  assert.equal(t.readText(heldKey(newestId, 1)), "newest-src");
  assert.equal(t.getShare(newestId)?.quarantined, 1);
  assert.equal(t.calls.head, 1);
  assert.equal(t.calls.get, 1);
  assert.equal(t.calls.put, 1);
});

test("missing sources cannot keep later shares out of the backfill queue", async () => {
  const t = setup();
  // Seed a full ROW_BATCH (50) of shares with missing sources ahead of a valid tail share.
  // Share 0 is 2-part with part 1 present and part 2 missing (partial salvage).
  // Share 1 is 20-part with all 20 sources missing (multi-part missing source).
  // Shares 2..49 are 1-part with missing sources.
  const partialId = idFor("maaaa", 0);
  t.seedShare({ id: partialId, status: "held", parts: 2, reports: 1, quarantined: 0 });
  t.seedReport("rm-0", partialId, "child-safety");
  t.putObject(shareKey(partialId, 1), "partial-1");

  const multiMissingId = idFor("maaaa", 1);
  t.seedShare({ id: multiMissingId, status: "held", parts: SHARE_MAX_PARTS, reports: 1, quarantined: 0 });
  t.seedReport("rm-1", multiMissingId, "child-safety");

  for (let i = 2; i < ROW_BATCH; i++) {
    const id = idFor("maaaa", i);
    t.seedShare({ id, status: "held", parts: 1, reports: 1, quarantined: 0 });
    t.seedReport(`rm-${i}`, id, "child-safety");
  }

  const tailId = "zzzzzzzz";
  t.seedShare({ id: tailId, status: "held", parts: 2, reports: 1, quarantined: 0 });
  t.seedReport("rm-tail", tailId, "child-safety");
  t.putObject(shareKey(tailId, 1), "tail-1");
  t.putObject(shareKey(tailId, 2), "tail-2");

  // Run repeated cleanups until the tail share is reached and copied.
  let runs = 0;
  while (t.getShare(tailId)?.quarantined !== 1 && runs < 20) {
    const budget = new SubrequestBudget(CRON_SUBREQUEST_LIMIT);
    await cleanupShares(t.store, t.db, null, NOW, budget);
    runs++;
  }

  // Existing part 1 of the partial share was salvaged into held/, and missing-source
  // shares were marked quarantined = 2 (not 1) so they cannot starve later shares.
  assert.equal(t.readText(heldKey(partialId, 1)), "partial-1");
  assert.equal(t.objects.has(heldKey(partialId, 2)), false);
  assert.equal(t.getShare(partialId)?.quarantined, 2);
  assert.equal(t.getShare(multiMissingId)?.quarantined, 2);
  // The tail share past the full batch of missing sources was reached and fully copied.
  assert.equal(t.readText(heldKey(tailId, 1)), "tail-1");
  assert.equal(t.readText(heldKey(tailId, 2)), "tail-2");
  assert.equal(t.getShare(tailId)?.quarantined, 1);

  // Subsequent run does zero R2 head/get/put calls on the missing-source or completed shares.
  t.calls.head = 0;
  t.calls.get = 0;
  t.calls.put = 0;
  await cleanupShares(t.store, t.db, null, NOW, new SubrequestBudget(CRON_SUBREQUEST_LIMIT));
  assert.equal(t.calls.head, 0);
  assert.equal(t.calls.get, 0);
  assert.equal(t.calls.put, 0);
});

test("backfillHeld chunks a 20-part share across runs without deadlocking or starving orphan sweeps", async () => {
  const t = setup();
  t.seedShare({ id: A, status: "held", parts: SHARE_MAX_PARTS, reports: 1, quarantined: 0 });
  t.seedReport("r20", A, "child-safety");
  for (let p = 1; p <= SHARE_MAX_PARTS; p++) {
    t.putObject(shareKey(A, p), `part-${p}`);
  }

  let runs = 0;
  while (t.getShare(A)?.quarantined !== 1 && runs < 10) {
    const budget = new SubrequestBudget(CRON_SUBREQUEST_LIMIT);
    budget.reserve(THUMBNAIL_RESERVED_SUBREQUESTS);
    await cleanupShares(t.store, t.db, null, NOW, budget);
    assert.ok(budget.remaining >= THUMBNAIL_RESERVED_SUBREQUESTS);
    runs++;
  }

  assert.equal(t.getShare(A)?.quarantined, 1);
  for (let p = 1; p <= SHARE_MAX_PARTS; p++) {
    assert.equal(t.readText(heldKey(A, p)), `part-${p}`);
  }

  // Next run spends zero head/get/put calls on the completed 20-part share.
  t.calls.head = 0;
  t.calls.get = 0;
  t.calls.put = 0;
  await cleanupShares(t.store, t.db, null, NOW, new SubrequestBudget(CRON_SUBREQUEST_LIMIT));
  assert.equal(t.calls.head, 0);
  assert.equal(t.calls.get, 0);
  assert.equal(t.calls.put, 0);
});

test("backfillHeld caps subrequests under a burst so all three orphan sweeps still run", async () => {
  const t = setup();
  // Seed 50 unquarantined held shares that still need held/ copies.
  for (let i = 0; i < 50; i++) {
    const id = idFor("baaaa", i);
    t.seedShare({ id, status: "held", parts: 1, reports: 1, quarantined: 0 });
    t.seedReport(`rb-${i}`, id, "child-safety");
    t.putObject(shareKey(id, 1), `burst-${i}`);
  }
  // Seed one orphan in each of the three swept prefixes.
  const orphanShare = "xsaaaaaa";
  const orphanPreserved = "xpaaaaaa";
  const orphanHeld = "xhaaaaaa";
  t.putObject(shareKey(orphanShare, 1), "orphan-share", OLD);
  t.putObject(preservedKey(orphanPreserved, 1), "orphan-preserved", OLD);
  t.putObject(heldKey(orphanHeld, 1), "orphan-held", OLD);

  const kv = new Map<string, string>();
  const cursor = {
    get: async (key: string) => kv.get(key) ?? null,
    put: async (key: string, value: string) => void kv.set(key, value),
    delete: async (key: string) => void kv.delete(key),
  };

  const budget = new SubrequestBudget(CRON_SUBREQUEST_LIMIT);
  budget.reserve(THUMBNAIL_RESERVED_SUBREQUESTS);

  const result = await cleanupShares(t.store, t.db, cursor, NOW, budget);

  // Backfill stays strictly within its local cap (12 subrequests total including SELECT + UPDATE).
  assert.ok(t.calls.head + t.calls.get + t.calls.put <= BACKFILL_SUBREQUEST_LIMIT - 2);
  // All three orphan sweeps still ran and removed their orphans.
  assert.equal(result.orphans, 3);
  assert.equal(t.objects.has(shareKey(orphanShare, 1)), false);
  assert.equal(t.objects.has(preservedKey(orphanPreserved, 1)), false);
  assert.equal(t.objects.has(heldKey(orphanHeld, 1)), false);
  // Thumbnail reservation was not clobbered by cleanupShares.
  assert.ok(budget.remaining >= THUMBNAIL_RESERVED_SUBREQUESTS);
  assert.equal(budget.available, budget.remaining - THUMBNAIL_RESERVED_SUBREQUESTS);
});

test("duplicate child-safety reports skip R2 copies and quarantineShareImages checks held/ before copying", async () => {
  const t = setup();
  t.seedShare({ id: A, status: "live", parts: 2, reports: 0, quarantined: 0 });
  t.putObject(shareKey(A, 1), "img-1");
  t.putObject(shareKey(A, 2), "img-2");

  // Simulate report.ts INSERT OR IGNORE + guard on first report.
  const submitReport = async (reportId: string, reporter: string, reason = "child-safety") => {
    const share = await t.db
      .prepare("SELECT status, parts, quarantined FROM shares WHERE id = ?")
      .bind(A)
      .first<{ status: string; parts: number; quarantined: number }>();
    assert.ok(share);
    const [inserted] = await t.db.batch([
      t.db
        .prepare(
          `INSERT OR IGNORE INTO share_reports (id, share_id, created_at, reason, details, reporter)
           VALUES (?, ?, ?, ?, ?, ?)`
        )
        .bind(reportId, A, NOW, reason, null, reporter),
    ]);
    if (shouldQuarantineReport(reason, inserted?.meta?.changes, share.quarantined)) {
      const allHeld = await quarantineShareImages(t.store, A, share.parts);
      if (allHeld) {
        await t.db.prepare("UPDATE shares SET quarantined = 1 WHERE id = ?").bind(A).run();
      }
    }
  };

  // First child-safety report copies both parts and sets quarantined = 1.
  await submitReport("r1", "reporter-1");
  assert.equal(t.getShare(A)?.quarantined, 1);
  assert.equal(t.calls.head, 2);
  assert.equal(t.calls.get, 2);
  assert.equal(t.calls.put, 2);

  // Duplicate report from same reporter (meta.changes = 0) skips quarantineShareImages completely.
  t.calls.head = 0;
  t.calls.get = 0;
  t.calls.put = 0;
  await submitReport("r1-dup", "reporter-1");
  assert.equal(t.calls.head, 0);
  assert.equal(t.calls.get, 0);
  assert.equal(t.calls.put, 0);

  // Second report from a different reporter sees share.quarantined = 1 and skips R2 calls too.
  await submitReport("r2", "reporter-2");
  assert.equal(t.calls.head, 0);
  assert.equal(t.calls.get, 0);
  assert.equal(t.calls.put, 0);

  // Direct call to quarantineShareImages when held/ already exists only calls head, never get/put.
  assert.equal(await quarantineShareImages(t.store, A, 2), true);
  assert.equal(t.calls.head, 2);
  assert.equal(t.calls.get, 0);
  assert.equal(t.calls.put, 0);

  // Missing part returns false so report.ts does not set quarantined = 1.
  t.putObject(shareKey(B, 1), "b1");
  assert.equal(await quarantineShareImages(t.store, B, 2), false);

  // After dismiss resets quarantined = 0 and deletes held/, a new child-safety report quarantines again.
  await runAdminActionCore(t.db, t.store, A, "dismiss", NOW);
  assert.equal(t.getShare(A)?.quarantined, 0);
  assert.equal(t.objects.has(heldKey(A, 1)), false);

  t.calls.head = 0;
  t.calls.get = 0;
  t.calls.put = 0;
  await submitReport("r3", "reporter-3");
  assert.equal(t.getShare(A)?.quarantined, 1);
  assert.equal(t.calls.put, 2);
  assert.equal(t.readText(heldKey(A, 1)), "img-1");
  assert.equal(t.readText(heldKey(A, 2)), "img-2");
});

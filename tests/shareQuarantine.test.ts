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
  PRESERVE_CLAIM_TTL_MS,
  quarantineShareImages,
  runAdminActionCore,
  shouldQuarantineReport,
  type ShareStore,
} from "../src/server/shareAdminCore.ts";
import {
  BACKFILL_CURSOR_KEY,
  BACKFILL_SUBREQUEST_LIMIT,
  cleanupShares,
  type ShareCleanupBucket,
  SWEEP_GRACE_MS,
} from "../src/server/shareCleanup.ts";
import { DAY_MS } from "../src/lib/time.ts";
import {
  heldKey,
  preservedKey,
  REMOVED_KEEP_MS,
  shareKey,
  SHARE_MAX_PARTS,
  SHARE_TTL_MS,
} from "../src/server/sharesCore.ts";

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
  const calls = { head: 0, get: 0, put: 0 };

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

  const getPreservedPrefix = (id: string) => {
    const row = sqlite.prepare("SELECT preserved_prefix FROM shares WHERE id = ?").get(id) as
      | { preserved_prefix: string | null }
      | undefined;
    return row?.preserved_prefix ?? null;
  };

  return { sqlite, db, store, objects, calls, putObject, seedShare, seedReport, readText, getShare, getPreservedPrefix };
};

const ID_A = "aaaaaaaa";
const ID_B = "bbbbbbbb";

test("report-time quarantine copies single-part and multi-part shares into held/", async () => {
  const ctx = setup();
  ctx.putObject(shareKey(ID_A, 1), "single-img", OLD, "image/jpeg");
  ctx.putObject(shareKey(ID_B, 1), "part-1", OLD, "image/png");
  ctx.putObject(shareKey(ID_B, 2), "part-2", OLD, "image/png");
  ctx.putObject(shareKey(ID_B, 3), "part-3", OLD, "image/png");

  assert.equal(await quarantineShareImages(ctx.store, ID_A, 1), true);
  assert.equal(await quarantineShareImages(ctx.store, ID_B, 3), true);

  assert.equal(ctx.readText(heldKey(ID_A, 1)), "single-img");
  assert.equal(ctx.objects.get(heldKey(ID_A, 1))?.contentType, "image/jpeg");
  assert.equal(ctx.readText(heldKey(ID_B, 1)), "part-1");
  assert.equal(ctx.readText(heldKey(ID_B, 2)), "part-2");
  assert.equal(ctx.readText(heldKey(ID_B, 3)), "part-3");
});

test("post-day-32 remove-csam preserves all parts from held/ even after shares/ is deleted by R2 lifecycle", async () => {
  const ctx = setup();
  const afterDay32 = NOW + 35 * DAY_MS;
  ctx.seedShare({ id: ID_A, status: "held", expires_at: NOW + 30 * DAY_MS, parts: 2, reports: 1 });
  ctx.seedReport("r1", ID_A, "child-safety");
  ctx.putObject(shareKey(ID_A, 1), "img-1");
  ctx.putObject(shareKey(ID_A, 2), "img-2");
  await quarantineShareImages(ctx.store, ID_A, 2);

  // Simulate the 32-day R2 lifecycle rule deleting shares/ objects.
  await ctx.store.delete([shareKey(ID_A, 1), shareKey(ID_A, 2)]);
  assert.equal(ctx.objects.has(shareKey(ID_A, 1)), false);
  assert.equal(ctx.objects.has(shareKey(ID_A, 2)), false);

  const res = await runAdminActionCore(ctx.db, ctx.store, ID_A, "remove-csam", afterDay32);
  assert.equal(res.ok, true);
  if (res.ok) {
    assert.match(res.message, /image preserved/);
  }
  const prefix = ctx.getPreservedPrefix(ID_A);
  assert.ok(prefix, "expected committed preserved_prefix");
  assert.equal(ctx.readText(preservedKey(ID_A, 1, prefix)), "img-1");
  assert.equal(ctx.readText(preservedKey(ID_A, 2, prefix)), "img-2");
  assert.equal(ctx.objects.has(heldKey(ID_A, 1)), false);
  assert.equal(ctx.objects.has(heldKey(ID_A, 2)), false);
  assert.deepEqual(ctx.getShare(ID_A), { status: "removed", preserved: 1, reports: 0, quarantined: 0 });
});

test("dismiss and remove delete held/ copies from R2", async () => {
  const ctx = setup();
  ctx.seedShare({ id: ID_A, status: "held", parts: 2, reports: 1, quarantined: 1 });
  ctx.seedReport("r1", ID_A, "child-safety");
  ctx.putObject(shareKey(ID_A, 1), "a1");
  ctx.putObject(shareKey(ID_A, 2), "a2");
  ctx.putObject(heldKey(ID_A, 1), "a1");
  ctx.putObject(heldKey(ID_A, 2), "a2");

  const dismissRes = await runAdminActionCore(ctx.db, ctx.store, ID_A, "dismiss", NOW);
  assert.equal(dismissRes.ok, true);
  assert.equal(ctx.objects.has(heldKey(ID_A, 1)), false);
  assert.equal(ctx.objects.has(heldKey(ID_A, 2)), false);
  assert.equal(ctx.objects.has(shareKey(ID_A, 1)), true);
  assert.equal(ctx.getShare(ID_A)?.quarantined, 0);

  ctx.seedShare({ id: ID_B, status: "held", parts: 2, reports: 1 });
  ctx.seedReport("r2", ID_B, "child-safety");
  ctx.putObject(shareKey(ID_B, 1), "b1");
  ctx.putObject(shareKey(ID_B, 2), "b2");
  ctx.putObject(heldKey(ID_B, 1), "b1");
  ctx.putObject(heldKey(ID_B, 2), "b2");

  const removeRes = await runAdminActionCore(ctx.db, ctx.store, ID_B, "remove", NOW);
  assert.equal(removeRes.ok, true);
  assert.equal(ctx.objects.has(shareKey(ID_B, 1)), false);
  assert.equal(ctx.objects.has(shareKey(ID_B, 2)), false);
  assert.equal(ctx.objects.has(heldKey(ID_B, 1)), false);
  assert.equal(ctx.objects.has(heldKey(ID_B, 2)), false);
});

test("restore expires past-expiry shares and re-copies missing shares/ from held/ for unexpired shares", async () => {
  const ctx = setup();
  // Unexpired held share whose shares/ copy is missing -> restored and re-copied from held/.
  ctx.seedShare({ id: ID_A, status: "held", expires_at: NOW + DAY_MS, parts: 2, reports: 1, quarantined: 1 });
  ctx.seedReport("r1", ID_A, "child-safety");
  ctx.putObject(heldKey(ID_A, 1), "restored-1");
  ctx.putObject(heldKey(ID_A, 2), "restored-2");

  const okRes = await runAdminActionCore(ctx.db, ctx.store, ID_A, "restore", NOW);
  assert.equal(okRes.ok, true);
  assert.deepEqual(ctx.getShare(ID_A), { status: "live", preserved: 0, reports: 0, quarantined: 0 });
  assert.equal(ctx.readText(shareKey(ID_A, 1)), "restored-1");
  assert.equal(ctx.readText(shareKey(ID_A, 2)), "restored-2");
  assert.equal(ctx.objects.has(heldKey(ID_A, 1)), false);
  assert.equal(ctx.objects.has(heldKey(ID_A, 2)), false);

  // Past-expiry held share -> rejected (409), marked expired, reports closed, held/ deleted.
  ctx.seedShare({ id: ID_B, status: "held", expires_at: NOW - 1, parts: 1, reports: 1, quarantined: 1 });
  ctx.seedReport("r2", ID_B, "child-safety");
  ctx.putObject(heldKey(ID_B, 1), "expired-img");

  const expiredRes = await runAdminActionCore(ctx.db, ctx.store, ID_B, "restore", NOW);
  assert.equal(expiredRes.ok, false);
  if (!expiredRes.ok) {
    assert.equal(expiredRes.status, 409);
  }
  assert.deepEqual(ctx.getShare(ID_B), { status: "expired", preserved: 0, reports: 0, quarantined: 0 });
  assert.equal(ctx.objects.has(heldKey(ID_B, 1)), false);
  assert.equal(ctx.objects.has(shareKey(ID_B, 1)), false);
});

test("cleanupShares backfills missing held/ objects and sweeps orphaned held/ objects", async () => {
  const ctx = setup();
  // A has an open child-safety report but is missing held/ part 2 -> backfill copies it.
  ctx.seedShare({ id: ID_A, status: "held", parts: 2, reports: 1 });
  ctx.seedReport("r1", ID_A, "child-safety");
  ctx.putObject(shareKey(ID_A, 1), "a1");
  ctx.putObject(shareKey(ID_A, 2), "a2");
  ctx.putObject(heldKey(ID_A, 1), "a1");

  // B had its child-safety report resolved -> its old held/ object is an orphan and must be swept.
  ctx.seedShare({ id: ID_B, status: "live", parts: 1, reports: 0 });
  ctx.seedReport("r2", ID_B, "child-safety", NOW - 100);
  ctx.putObject(shareKey(ID_B, 1), "b1");
  ctx.putObject(heldKey(ID_B, 1), "b1", OLD);

  // Fresh unreferenced held/ upload within grace period is kept.
  const idC = "cccccccc";
  ctx.putObject(heldKey(idC, 1), "fresh", new Date(NOW - SWEEP_GRACE_MS + 1000));

  const result = await cleanupShares(ctx.store, ctx.db, null, NOW);
  assert.equal(result.orphans, 1);
  assert.equal(ctx.readText(heldKey(ID_A, 1)), "a1");
  assert.equal(ctx.readText(heldKey(ID_A, 2)), "a2");
  assert.equal(ctx.getShare(ID_A)?.quarantined, 1);
  assert.equal(ctx.objects.has(heldKey(ID_B, 1)), false);
  assert.equal(ctx.objects.has(heldKey(idC, 1)), true);
});

const idFor = (prefix: string, index: number) => {
  const alphabet = "abcdefghijkmnpqrstuvwxyz23456789";
  return `${prefix}${alphabet[Math.floor(index / 1024) % 32]}${alphabet[Math.floor(index / 32) % 32]}${alphabet[index % 32]}`;
};

test("already-quarantined shares cause zero R2 head calls in backfillHeld", async () => {
  const ctx = setup();
  for (let i = 0; i < 10; i++) {
    const id = idFor("qaaaa", i);
    ctx.seedShare({ id, status: "held", parts: 3, reports: 1, quarantined: 1 });
    ctx.seedReport(`rq-${i}`, id, "child-safety");
    for (let part = 1; part <= 3; part++) {
      ctx.putObject(heldKey(id, part), `held-${i}-${part}`);
    }
  }

  await cleanupShares(ctx.store, ctx.db, null, NOW);
  assert.equal(ctx.calls.head, 0);
  assert.equal(ctx.calls.get, 0);
  assert.equal(ctx.calls.put, 0);

  // An unquarantined share gets backfilled and marked quarantined = 1 on run 1,
  // then causes zero R2 head calls on run 2.
  ctx.seedShare({ id: ID_A, status: "held", parts: 2, reports: 1, quarantined: 0 });
  ctx.seedReport("ra", ID_A, "child-safety");
  ctx.putObject(shareKey(ID_A, 1), "a1");
  ctx.putObject(shareKey(ID_A, 2), "a2");

  await cleanupShares(ctx.store, ctx.db, null, NOW);
  assert.equal(ctx.getShare(ID_A)?.quarantined, 1);
  assert.equal(ctx.calls.head, 2);
  assert.equal(ctx.calls.put, 2);

  ctx.calls.head = 0;
  ctx.calls.get = 0;
  ctx.calls.put = 0;
  await cleanupShares(ctx.store, ctx.db, null, NOW);
  assert.equal(ctx.calls.head, 0);
  assert.equal(ctx.calls.get, 0);
  assert.equal(ctx.calls.put, 0);
});

test("backfillHeld leaves quarantined = 0 when a source part is missing", async () => {
  const ctx = setup();
  ctx.seedShare({ id: ID_A, status: "held", parts: 2, reports: 1, quarantined: 0 });
  ctx.seedReport("ra", ID_A, "child-safety");
  ctx.putObject(shareKey(ID_A, 1), "a1");
  // Part 2 missing from both shares/ and held/.

  await cleanupShares(ctx.store, ctx.db, null, NOW);
  assert.equal(ctx.readText(heldKey(ID_A, 1)), "a1");
  assert.equal(ctx.objects.has(heldKey(ID_A, 2)), false);
  assert.equal(ctx.getShare(ID_A)?.quarantined, 0);
});

test("backfillHeld caps subrequests under a burst so all three orphan sweeps still run", async () => {
  const ctx = setup();
  // Seed 50 unquarantined held shares that still need held/ copies.
  for (let i = 0; i < 50; i++) {
    const id = idFor("baaaa", i);
    ctx.seedShare({ id, status: "held", parts: 1, reports: 1, quarantined: 0 });
    ctx.seedReport(`rb-${i}`, id, "child-safety");
    ctx.putObject(shareKey(id, 1), `burst-${i}`);
  }
  // Seed one orphan in each of the three swept prefixes.
  const orphanShare = "xsaaaaaa";
  const orphanPreserved = "xpaaaaaa";
  const orphanHeld = "xhaaaaaa";
  ctx.putObject(shareKey(orphanShare, 1), "orphan-share", OLD);
  ctx.putObject(preservedKey(orphanPreserved, 1), "orphan-preserved", OLD);
  ctx.putObject(heldKey(orphanHeld, 1), "orphan-held", OLD);

  const kv = new Map<string, string>();
  const cursor = {
    get: async (key: string) => kv.get(key) ?? null,
    put: async (key: string, value: string) => void kv.set(key, value),
    delete: async (key: string) => void kv.delete(key),
  };

  const budget = new SubrequestBudget(CRON_SUBREQUEST_LIMIT);
  budget.reserve(THUMBNAIL_RESERVED_SUBREQUESTS);

  const result = await cleanupShares(ctx.store, ctx.db, cursor, NOW, budget);

  // Backfill stays strictly within its local cap (including SELECT + UPDATE).
  assert.ok(ctx.calls.head + ctx.calls.get + ctx.calls.put <= BACKFILL_SUBREQUEST_LIMIT - 2);
  // All three orphan sweeps still ran and removed their orphans.
  assert.equal(result.orphans, 3);
  assert.equal(ctx.objects.has(shareKey(orphanShare, 1)), false);
  assert.equal(ctx.objects.has(preservedKey(orphanPreserved, 1)), false);
  assert.equal(ctx.objects.has(heldKey(orphanHeld, 1)), false);
  // Thumbnail reservation was not clobbered by cleanupShares.
  assert.ok(budget.remaining >= THUMBNAIL_RESERVED_SUBREQUESTS);
  assert.equal(budget.available, budget.remaining - THUMBNAIL_RESERVED_SUBREQUESTS);
});

test("duplicate child-safety reports skip R2 copies and quarantineShareImages checks held/ before copying", async () => {
  const ctx = setup();
  ctx.seedShare({ id: ID_A, status: "live", parts: 2, reports: 0, quarantined: 0 });
  ctx.putObject(shareKey(ID_A, 1), "img-1");
  ctx.putObject(shareKey(ID_A, 2), "img-2");

  // Simulate report.ts INSERT OR IGNORE + guard on first report.
  const submitReport = async (reportId: string, reporter: string, reason = "child-safety") => {
    const share = await ctx.db
      .prepare("SELECT status, parts, quarantined FROM shares WHERE id = ?")
      .bind(ID_A)
      .first<{ status: string; parts: number; quarantined: number }>();
    assert.ok(share);
    const [inserted] = await ctx.db.batch([
      ctx.db
        .prepare(
          `INSERT OR IGNORE INTO share_reports (id, share_id, created_at, reason, details, reporter)
           VALUES (?, ?, ?, ?, ?, ?)`
        )
        .bind(reportId, ID_A, NOW, reason, null, reporter),
    ]);
    if (shouldQuarantineReport(reason, inserted?.meta?.changes, share.quarantined)) {
      const allHeld = await quarantineShareImages(ctx.store, ID_A, share.parts);
      if (allHeld) {
        await ctx.db.prepare("UPDATE shares SET quarantined = 1 WHERE id = ?").bind(ID_A).run();
      }
    }
  };

  // First child-safety report copies both parts and sets quarantined = 1.
  await submitReport("r1", "reporter-1");
  assert.equal(ctx.getShare(ID_A)?.quarantined, 1);
  assert.equal(ctx.calls.head, 2);
  assert.equal(ctx.calls.get, 2);
  assert.equal(ctx.calls.put, 2);

  // Duplicate report from same reporter (meta.changes = 0) skips quarantineShareImages completely.
  ctx.calls.head = 0;
  ctx.calls.get = 0;
  ctx.calls.put = 0;
  await submitReport("r1-dup", "reporter-1");
  assert.equal(ctx.calls.head, 0);
  assert.equal(ctx.calls.get, 0);
  assert.equal(ctx.calls.put, 0);

  // Second report from a different reporter sees share.quarantined = 1 and skips R2 calls too.
  await submitReport("r2", "reporter-2");
  assert.equal(ctx.calls.head, 0);
  assert.equal(ctx.calls.get, 0);
  assert.equal(ctx.calls.put, 0);

  // Direct call to quarantineShareImages when held/ already exists only calls head, never get/put.
  assert.equal(await quarantineShareImages(ctx.store, ID_A, 2), true);
  assert.equal(ctx.calls.head, 2);
  assert.equal(ctx.calls.get, 0);
  assert.equal(ctx.calls.put, 0);

  // Missing part returns false so report.ts does not set quarantined = 1.
  ctx.putObject(shareKey(ID_B, 1), "b1");
  assert.equal(await quarantineShareImages(ctx.store, ID_B, 2), false);

  // After dismiss resets quarantined = 0 and deletes held/, a new child-safety report quarantines again.
  await runAdminActionCore(ctx.db, ctx.store, ID_A, "dismiss", NOW);
  assert.equal(ctx.getShare(ID_A)?.quarantined, 0);
  assert.equal(ctx.objects.has(heldKey(ID_A, 1)), false);

  ctx.calls.head = 0;
  ctx.calls.get = 0;
  ctx.calls.put = 0;
  await submitReport("r3", "reporter-3");
  assert.equal(ctx.getShare(ID_A)?.quarantined, 1);
  assert.equal(ctx.calls.put, 2);
  assert.equal(ctx.readText(heldKey(ID_A, 1)), "img-1");
  assert.equal(ctx.readText(heldKey(ID_A, 2)), "img-2");
});

test("backfillHeld completes a 20-part held share across runs without deadlocking subsequent shares", async () => {
  const ctx = setup();
  ctx.seedShare({ id: ID_A, status: "held", parts: SHARE_MAX_PARTS, reports: 1, quarantined: 0 });
  ctx.seedReport("r-max", ID_A, "child-safety");
  for (let part = 1; part <= SHARE_MAX_PARTS; part++) {
    ctx.putObject(shareKey(ID_A, part), `max-part-${part}`);
  }
  ctx.seedShare({ id: ID_B, status: "held", parts: 1, reports: 1, quarantined: 0 });
  ctx.seedReport("r-next", ID_B, "child-safety");
  ctx.putObject(shareKey(ID_B, 1), "next-share");

  // Run nightly cleanup repeatedly until both the 20-part share and the following share finish.
  for (let run = 0; run < 10; run++) {
    const budget = new SubrequestBudget(CRON_SUBREQUEST_LIMIT);
    budget.reserve(THUMBNAIL_RESERVED_SUBREQUESTS);
    await cleanupShares(ctx.store, ctx.db, null, NOW, budget);
    if (ctx.getShare(ID_A)?.quarantined === 1 && ctx.getShare(ID_B)?.quarantined === 1) {
      break;
    }
  }

  assert.equal(ctx.getShare(ID_A)?.quarantined, 1);
  assert.equal(ctx.getShare(ID_B)?.quarantined, 1);
  for (let part = 1; part <= SHARE_MAX_PARTS; part++) {
    assert.equal(ctx.readText(heldKey(ID_A, part)), `max-part-${part}`);
  }
  assert.equal(ctx.readText(heldKey(ID_B, 1)), "next-share");
});

test("two-part restore fails recoverably and leaves hold, reports, and retained objects intact when part 2 is missing", async () => {
  const ctx = setup();
  ctx.seedShare({ id: ID_A, status: "held", expires_at: NOW + DAY_MS, parts: 2, reports: 1, quarantined: 1 });
  ctx.seedReport("r1", ID_A, "child-safety");
  ctx.putObject(shareKey(ID_A, 1), "live-part-1");
  ctx.putObject(heldKey(ID_A, 1), "held-part-1");
  // Part 2 is missing from both shares/ and held/.

  const res = await runAdminActionCore(ctx.db, ctx.store, ID_A, "restore", NOW);
  assert.equal(res.ok, false);
  if (!res.ok) {
    assert.equal(res.status, 409);
    assert.equal(res.expectedParts, 2);
    assert.deepEqual(res.missingParts, [2]);
    assert.match(res.error, /missing image part\(s\) 2/i);
  }

  // Database state remains held with open report and no restored_at timestamp.
  assert.deepEqual(ctx.getShare(ID_A), { status: "held", preserved: 0, reports: 1, quarantined: 1 });
  const restoredAt = (
    ctx.sqlite.prepare("SELECT restored_at FROM shares WHERE id = ?").get(ID_A) as { restored_at: number | null }
  ).restored_at;
  assert.equal(restoredAt, null);
  const openReports = (
    ctx.sqlite
      .prepare("SELECT COUNT(*) AS count FROM share_reports WHERE share_id = ? AND resolved_at IS NULL")
      .get(ID_A) as { count: number }
  ).count;
  assert.equal(openReports, 1);

  // Retained objects in both shares/ and held/ are left intact.
  assert.equal(ctx.readText(shareKey(ID_A, 1)), "live-part-1");
  assert.equal(ctx.readText(heldKey(ID_A, 1)), "held-part-1");
  assert.equal(ctx.objects.has(shareKey(ID_A, 2)), false);
  assert.equal(ctx.objects.has(heldKey(ID_A, 2)), false);

  // Unavailable storage also returns a recoverable error without modifying DB or objects.
  const noStoreRes = await runAdminActionCore(ctx.db, null, ID_A, "restore", NOW);
  assert.equal(noStoreRes.ok, false);
  if (!noStoreRes.ok) {
    assert.equal(noStoreRes.status, 503);
  }
  assert.deepEqual(ctx.getShare(ID_A), { status: "held", preserved: 0, reports: 1, quarantined: 1 });
});

test("two-part remove-csam keeps part 2, reports missing part 1 without setting preserved, and succeeds on retry before cleanup", async () => {
  const ctx = setup();
  ctx.seedShare({ id: ID_A, status: "held", expires_at: NOW + DAY_MS, parts: 2, reports: 1, quarantined: 0 });
  ctx.seedReport("r1", ID_A, "child-safety");
  // Only part 2 is available; part 1 is missing from both held/ and shares/.
  ctx.putObject(heldKey(ID_A, 2), "img-part-2");

  const partial = await runAdminActionCore(ctx.db, ctx.store, ID_A, "remove-csam", NOW);
  assert.equal(partial.ok, false);
  if (!partial.ok) {
    assert.equal(partial.status, 409);
    assert.equal(partial.expectedParts, 2);
    assert.deepEqual(partial.copiedParts, [2]);
    assert.deepEqual(partial.missingParts, [1]);
    assert.match(partial.error, /1 of 2/i);
    assert.match(partial.error, /missing part\(s\) 1/i);
  }

  // Available copy is kept under the partial preserved_prefix, source held/ object is kept,
  // and DB stays held with preserved = 0.
  const partialPrefix = ctx.getPreservedPrefix(ID_A);
  assert.ok(partialPrefix, "expected partial preserved_prefix");
  assert.equal(ctx.readText(preservedKey(ID_A, 2, partialPrefix)), "img-part-2");
  assert.equal(ctx.objects.has(preservedKey(ID_A, 1, partialPrefix)), false);
  assert.equal(ctx.readText(heldKey(ID_A, 2)), "img-part-2");
  assert.deepEqual(ctx.getShare(ID_A), { status: "held", preserved: 0, reports: 1, quarantined: 0 });
  const openReports = (
    ctx.sqlite
      .prepare("SELECT COUNT(*) AS count FROM share_reports WHERE share_id = ? AND resolved_at IS NULL")
      .get(ID_A) as { count: number }
  ).count;
  assert.equal(openReports, 1);
  const blockedUsers = (
    ctx.sqlite.prepare("SELECT COUNT(*) AS count FROM share_blocks WHERE kind = 'user'").get() as { count: number }
  ).count;
  assert.equal(blockedUsers, 0);

  // Nightly cleanup past SWEEP_GRACE_MS retains both the partial preserved_prefix copy and held/ copy
  // while child-safety hold is open, and sweeps unrelated abandoned attempt prefixes.
  ctx.putObject(preservedKey(ID_A, 2, "abandonedprefix1"), "stale-copy", OLD);
  await cleanupShares(ctx.store, ctx.db, null, NOW + 2 * SWEEP_GRACE_MS);
  assert.equal(ctx.readText(preservedKey(ID_A, 2, partialPrefix)), "img-part-2");
  assert.equal(ctx.objects.has(preservedKey(ID_A, 2, "abandonedprefix1")), false);
  assert.equal(ctx.readText(heldKey(ID_A, 2)), "img-part-2");

  // Once part 1 becomes available, retrying remove-csam completes preservation under a fresh committed prefix
  // and removes the share.
  ctx.putObject(heldKey(ID_A, 1), "img-part-1");
  const retry = await runAdminActionCore(ctx.db, ctx.store, ID_A, "remove-csam", NOW + 2 * SWEEP_GRACE_MS);
  assert.equal(retry.ok, true);
  if (retry.ok) {
    assert.match(retry.message, /image preserved/i);
  }
  const committedPrefix = ctx.getPreservedPrefix(ID_A);
  assert.ok(committedPrefix && committedPrefix !== partialPrefix);
  assert.deepEqual(ctx.getShare(ID_A), { status: "removed", preserved: 1, reports: 0, quarantined: 0 });
  assert.equal(ctx.readText(preservedKey(ID_A, 1, committedPrefix)), "img-part-1");
  assert.equal(ctx.readText(preservedKey(ID_A, 2, committedPrefix)), "img-part-2");
  assert.equal(ctx.objects.has(preservedKey(ID_A, 2, partialPrefix)), false);
  assert.equal(ctx.objects.has(heldKey(ID_A, 1)), false);
  assert.equal(ctx.objects.has(heldKey(ID_A, 2)), false);
  const blockedAfter = (
    ctx.sqlite.prepare("SELECT COUNT(*) AS count FROM share_blocks WHERE kind = 'user' AND value = 'u1'").get() as {
      count: number;
    }
  ).count;
  assert.equal(blockedAfter, 1);
});

test("backfillHeld rotates across runs and wraps around so missing sources ahead do not starve a complete share", async () => {
  const ctx = setup();
  // Seed 10 incomplete held shares (all missing sources in shares/) sorted ahead of a complete share.
  const incompleteIds: string[] = [];
  for (let i = 0; i < 10; i++) {
    const id = idFor("aaaaa", i);
    incompleteIds.push(id);
    ctx.seedShare({ id, status: "held", parts: 2, reports: 1, quarantined: 0 });
    ctx.seedReport(`r-inc-${i}`, id, "child-safety");
  }
  const completeId = "zzzzzzzz";
  ctx.seedShare({ id: completeId, status: "held", parts: 2, reports: 1, quarantined: 0 });
  ctx.seedReport("r-complete", completeId, "child-safety");
  ctx.putObject(shareKey(completeId, 1), "complete-1");
  ctx.putObject(shareKey(completeId, 2), "complete-2");

  const kv = new Map<string, string>();
  const cursor = {
    get: async (key: string) => kv.get(key) ?? null,
    put: async (key: string, value: string) => void kv.set(key, value),
    delete: async (key: string) => void kv.delete(key),
  };

  // Run 1 hits the subrequest cap on early incomplete shares and persists the last attempted ID.
  const run1Budget = new SubrequestBudget(CRON_SUBREQUEST_LIMIT);
  run1Budget.reserve(THUMBNAIL_RESERVED_SUBREQUESTS);
  await cleanupShares(ctx.store, ctx.db, cursor, NOW, run1Budget);
  assert.equal(ctx.getShare(completeId)?.quarantined, 0);
  const firstCursor = kv.get(BACKFILL_CURSOR_KEY);
  assert.ok(firstCursor && incompleteIds.includes(firstCursor), `expected cursor in incompleteIds, got ${firstCursor}`);

  // Subsequent runs advance past the incomplete shares, reach the complete share, and wrap around.
  for (let run = 0; run < 6; run++) {
    const budget = new SubrequestBudget(CRON_SUBREQUEST_LIMIT);
    budget.reserve(THUMBNAIL_RESERVED_SUBREQUESTS);
    await cleanupShares(ctx.store, ctx.db, cursor, NOW, budget);
    if (ctx.getShare(completeId)?.quarantined === 1 && !kv.has(BACKFILL_CURSOR_KEY)) {
      break;
    }
  }

  assert.equal(ctx.getShare(completeId)?.quarantined, 1);
  assert.equal(ctx.readText(heldKey(completeId, 1)), "complete-1");
  assert.equal(ctx.readText(heldKey(completeId, 2)), "complete-2");
  // Cursor cleared after reaching the end so the next run wraps around to the beginning.
  assert.equal(kv.has(BACKFILL_CURSOR_KEY), false);

  // One more run wraps back around to the earliest incomplete share.
  const wrapBudget = new SubrequestBudget(CRON_SUBREQUEST_LIMIT);
  wrapBudget.reserve(THUMBNAIL_RESERVED_SUBREQUESTS);
  await cleanupShares(ctx.store, ctx.db, cursor, NOW, wrapBudget);
  assert.equal(kv.get(BACKFILL_CURSOR_KEY), firstCursor);
});

test("overlapping remove-csam with one failed batch preserves all committed copies and tracks individual writes", async () => {
  const ctx = setup();
  ctx.sqlite.prepare("UPDATE share_site_stats SET stored_bytes = 2000 WHERE id = 1").run();
  ctx.sqlite
    .prepare(
      `INSERT INTO shares (id, user_id, created_at, expires_at, status, platform, source_url, title, alt_text, parts, reports, quarantined, bytes)
       VALUES (?, 'u1', ?, ?, 'held', 'x', 'https://x.com/a/status/1', 't', 'alt', 2, 1, 1, 2000)`
    )
    .run(ID_A, NOW - 1000, NOW + SHARE_TTL_MS);
  ctx.seedReport("r1", ID_A, "child-safety");
  ctx.putObject(heldKey(ID_A, 1), "csam-part-1");
  ctx.putObject(heldKey(ID_A, 2), "csam-part-2");

  // 1. Simulate attempt 1 acquiring the claim, writing both preserved parts, and pausing before db.batch
  //    while attempt 2 overlaps:
  //    - While attempt 1's claim is active, an overlapping call at NOW is rejected with 409 without touching R2.
  //    - Once attempt 1's claim expires (NOW + PRESERVE_CLAIM_TTL_MS + 1), attempt 2 takes over and commits.
  //    - Then attempt 1's db.batch fails; its rollback must NOT delete attempt 2's committed copies.
  let releaseAttempt1Batch!: () => void;
  const attempt1AtBatch = new Promise<void>((resolve) => {
    releaseAttempt1Batch = resolve;
  });
  let attempt1WaitingForGate!: () => void;
  const attempt1ReachedBatch = new Promise<void>((resolve) => {
    attempt1WaitingForGate = resolve;
  });

  const failingAttempt1Db: AdminDb = {
    prepare: (sql: string) => ctx.db.prepare(sql),
    async batch() {
      attempt1WaitingForGate();
      await attempt1AtBatch;
      throw new Error("attempt 1 D1 batch failed");
    },
  };

  const attempt1Promise = runAdminActionCore(failingAttempt1Db, ctx.store, ID_A, "remove-csam", NOW);
  await attempt1ReachedBatch;

  // Overlapping attempt while attempt 1's claim is still fresh -> rejected with 409.
  const overlapping = await runAdminActionCore(ctx.db, ctx.store, ID_A, "remove-csam", NOW + 1000);
  assert.equal(overlapping.ok, false);
  if (!overlapping.ok) {
    assert.equal(overlapping.status, 409);
  }

  // Attempt 2 runs after claim TTL expires and commits successfully.
  const attempt2 = await runAdminActionCore(ctx.db, ctx.store, ID_A, "remove-csam", NOW + PRESERVE_CLAIM_TTL_MS + 1);
  assert.equal(attempt2.ok, true);
  assert.deepEqual(ctx.getShare(ID_A), { status: "removed", preserved: 1, reports: 0, quarantined: 0 });
  // Preserved CSAM removal keeps stored_bytes counted in share_site_stats.
  const storedAfterCommit = (
    ctx.sqlite.prepare("SELECT stored_bytes FROM share_site_stats WHERE id = 1").get() as { stored_bytes: number }
  ).stored_bytes;
  assert.equal(storedAfterCommit, 2000);

  // Now let attempt 1's batch fail and run its rollback handler.
  releaseAttempt1Batch();
  await assert.rejects(() => attempt1Promise, /attempt 1 D1 batch failed/);

  // All committed preserved copies from attempt 2 must survive intact under its committed prefix!
  const committedPrefixA = ctx.getPreservedPrefix(ID_A);
  assert.ok(committedPrefixA, "expected committed preserved_prefix for ID_A");
  assert.equal(ctx.readText(preservedKey(ID_A, 1, committedPrefixA)), "csam-part-1");
  assert.equal(ctx.readText(preservedKey(ID_A, 2, committedPrefixA)), "csam-part-2");
  assert.deepEqual(ctx.getShare(ID_A), { status: "removed", preserved: 1, reports: 0, quarantined: 0 });

  // 2. Mid-preservation put failure rolls back ONLY keys written in this attempt (keeping pre-existing preserved keys)
  //    and leaves the claim released so a retry can succeed.
  ctx.seedShare({ id: ID_B, status: "held", parts: 3, reports: 1, quarantined: 1 });
  ctx.seedReport("r2", ID_B, "child-safety");
  ctx.putObject(preservedKey(ID_B, 1), "pre-existing-part-1");
  ctx.putObject(heldKey(ID_B, 2), "held-part-2");
  ctx.putObject(heldKey(ID_B, 3), "held-part-3");

  const failingPutStore: ShareStore = {
    head: (key) => ctx.store.head(key),
    get: (key) => ctx.store.get(key),
    delete: (keys) => ctx.store.delete(keys),
    async put(key, value, options) {
      if (key.startsWith(`preserved/${ID_B}/`) && key.endsWith("/3")) {
        throw new Error("put failed on part 3");
      }
      return ctx.store.put(key, value, options);
    },
  };

  await assert.rejects(
    () => runAdminActionCore(ctx.db, failingPutStore, ID_B, "remove-csam", NOW),
    /put failed on part 3/
  );
  // Pre-existing legacy part 1 survives; attempt-scoped writes were rolled back.
  assert.equal(ctx.readText(preservedKey(ID_B, 1)), "pre-existing-part-1");
  assert.deepEqual(
    [...ctx.objects.keys()].filter((key) => key.startsWith(`preserved/${ID_B}/`)),
    []
  );
  assert.deepEqual(ctx.getShare(ID_B), { status: "held", preserved: 0, reports: 1, quarantined: 1 });

  // Retry immediately succeeds because the failed attempt released its claim.
  const retryB = await runAdminActionCore(ctx.db, ctx.store, ID_B, "remove-csam", NOW);
  assert.equal(retryB.ok, true);
  const committedPrefixB = ctx.getPreservedPrefix(ID_B);
  assert.ok(committedPrefixB, "expected committed preserved_prefix for ID_B");
  assert.equal(ctx.readText(preservedKey(ID_B, 1, committedPrefixB)), "pre-existing-part-1");
  assert.equal(ctx.readText(preservedKey(ID_B, 2, committedPrefixB)), "held-part-2");
  assert.equal(ctx.readText(preservedKey(ID_B, 3, committedPrefixB)), "held-part-3");

  // 3. Rollback keeps the claim held until written preserved keys are deleted,
  //    so an overlapping moderator arriving mid-rollback gets 409 while the claim is fresh.
  const ID_C = "cccccccc";
  ctx.seedShare({ id: ID_C, status: "held", parts: 2, reports: 1, quarantined: 1 });
  ctx.seedReport("r3", ID_C, "child-safety");
  ctx.putObject(heldKey(ID_C, 1), "held-c-1");
  ctx.putObject(heldKey(ID_C, 2), "held-c-2");

  let releaseRollbackDelete!: () => void;
  const rollbackDeleteGate = new Promise<void>((resolve) => {
    releaseRollbackDelete = resolve;
  });
  let markEnteredRollbackDelete!: () => void;
  const enteredRollbackDelete = new Promise<void>((resolve) => {
    markEnteredRollbackDelete = resolve;
  });

  const pausingDeleteStore: ShareStore = {
    head: (key) => ctx.store.head(key),
    get: (key) => ctx.store.get(key),
    put: (key, value, options) => ctx.store.put(key, value, options),
    async delete(keys) {
      markEnteredRollbackDelete();
      await rollbackDeleteGate;
      return ctx.store.delete(keys);
    },
  };
  const failingBatchDbC: AdminDb = {
    prepare: (sql: string) => ctx.db.prepare(sql),
    async batch() {
      throw new Error("batch C failed");
    },
  };

  const failingAttemptC = runAdminActionCore(failingBatchDbC, pausingDeleteStore, ID_C, "remove-csam", NOW);
  await enteredRollbackDelete;

  // Overlapping attempt while rollback delete is in flight must be blocked with 409.
  const midRollbackOverlap = await runAdminActionCore(ctx.db, ctx.store, ID_C, "remove-csam", NOW + 100);
  assert.equal(midRollbackOverlap.ok, false);
  if (!midRollbackOverlap.ok) {
    assert.equal(midRollbackOverlap.status, 409);
  }

  releaseRollbackDelete();
  await assert.rejects(() => failingAttemptC, /batch C failed/);

  // Once rollback completes and releases the claim, a retry succeeds and preserves all parts.
  const retryC = await runAdminActionCore(ctx.db, ctx.store, ID_C, "remove-csam", NOW + 200);
  assert.equal(retryC.ok, true);
  const committedPrefixC = ctx.getPreservedPrefix(ID_C);
  assert.ok(committedPrefixC, "expected committed preserved_prefix for ID_C");
  assert.equal(ctx.readText(preservedKey(ID_C, 1, committedPrefixC)), "held-c-1");
  assert.equal(ctx.readText(preservedKey(ID_C, 2, committedPrefixC)), "held-c-2");
});

test("stalled rollback delete resuming after claim expiry and retry commit never deletes committed parts", async () => {
  const ctx = setup();
  const ID_D = "dddddddd";
  ctx.seedShare({ id: ID_D, status: "held", parts: 3, reports: 1, quarantined: 1 });
  ctx.seedReport("r4", ID_D, "child-safety");
  ctx.putObject(heldKey(ID_D, 1), "evidence-part-1");
  ctx.putObject(heldKey(ID_D, 2), "evidence-part-2");
  ctx.putObject(heldKey(ID_D, 3), "evidence-part-3");

  let releaseStalledDelete!: () => void;
  const stalledDeleteGate = new Promise<void>((resolve) => {
    releaseStalledDelete = resolve;
  });
  let markEnteredDelete!: () => void;
  const enteredDelete = new Promise<void>((resolve) => {
    markEnteredDelete = resolve;
  });
  const deletedByAttempt1: string[] = [];

  const stallingDeleteStore: ShareStore = {
    head: (key) => ctx.store.head(key),
    get: (key) => ctx.store.get(key),
    put: (key, value, options) => ctx.store.put(key, value, options),
    async delete(keys) {
      deletedByAttempt1.push(...keys);
      markEnteredDelete();
      await stalledDeleteGate;
      return ctx.store.delete(keys);
    },
  };
  const failingBatchDb: AdminDb = {
    prepare: (sql: string) => ctx.db.prepare(sql),
    async batch() {
      throw new Error("attempt 1 batch failed");
    },
  };

  // Attempt 1 writes its attempt-scoped preserved copies, fails db.batch, and stalls inside deleteBatchedKeys.
  const attempt1 = runAdminActionCore(failingBatchDb, stallingDeleteStore, ID_D, "remove-csam", NOW);
  await enteredDelete;
  assert.equal(deletedByAttempt1.length, 3);

  // Advance clock past PRESERVE_CLAIM_TTL_MS so attempt 2 takes over the expired claim and commits.
  const afterExpiry = NOW + PRESERVE_CLAIM_TTL_MS + 1;
  const attempt2 = await runAdminActionCore(ctx.db, ctx.store, ID_D, "remove-csam", afterExpiry);
  assert.equal(attempt2.ok, true);
  const committedPrefix = ctx.getPreservedPrefix(ID_D);
  assert.ok(committedPrefix, "expected attempt 2 committed preserved_prefix");

  // Resume attempt 1's stalled rollback delete and wait for it to reject.
  releaseStalledDelete();
  await assert.rejects(() => attempt1, /attempt 1 batch failed/);

  // Every committed part from attempt 2 must survive intact and all attempt 1 copies must be gone.
  assert.deepEqual(ctx.getShare(ID_D), { status: "removed", preserved: 1, reports: 0, quarantined: 0 });
  assert.equal(ctx.getPreservedPrefix(ID_D), committedPrefix);
  assert.equal(ctx.readText(preservedKey(ID_D, 1, committedPrefix)), "evidence-part-1");
  assert.equal(ctx.readText(preservedKey(ID_D, 2, committedPrefix)), "evidence-part-2");
  assert.equal(ctx.readText(preservedKey(ID_D, 3, committedPrefix)), "evidence-part-3");
  for (const rolledBackKey of deletedByAttempt1) {
    assert.equal(ctx.objects.has(rolledBackKey), false);
  }

  // Nightly cleanup retains committed prefix before REMOVED_KEEP_MS and purges it after REMOVED_KEEP_MS.
  await cleanupShares(ctx.store, ctx.db, null, afterExpiry + 2 * SWEEP_GRACE_MS);
  assert.equal(ctx.readText(preservedKey(ID_D, 1, committedPrefix)), "evidence-part-1");
  assert.equal(ctx.readText(preservedKey(ID_D, 2, committedPrefix)), "evidence-part-2");
  assert.equal(ctx.readText(preservedKey(ID_D, 3, committedPrefix)), "evidence-part-3");

  const purgeRes = await cleanupShares(ctx.store, ctx.db, null, afterExpiry + REMOVED_KEEP_MS + 1);
  assert.equal(purgeRes.purged, 1);
  assert.equal(ctx.objects.has(preservedKey(ID_D, 1, committedPrefix)), false);
  assert.equal(ctx.objects.has(preservedKey(ID_D, 2, committedPrefix)), false);
  assert.equal(ctx.objects.has(preservedKey(ID_D, 3, committedPrefix)), false);
});

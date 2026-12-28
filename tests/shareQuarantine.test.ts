import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { DatabaseSync } from "node:sqlite";

import {
  type AdminBoundStatement,
  type AdminDb,
  quarantineShareImages,
  runAdminActionCore,
  type ShareStore,
} from "../src/server/shareAdminCore.ts";
import {
  cleanupShares,
  type ShareCleanupBucket,
  SWEEP_GRACE_MS,
} from "../src/server/shareCleanup.ts";
import { DAY_MS } from "../src/lib/time.ts";
import { heldKey, preservedKey, shareKey, SHARE_TTL_MS } from "../src/server/sharesCore.ts";

const NOW = Date.UTC(2026, 11, 1, 4, 17);
const OLD = new Date(NOW - 2 * SWEEP_GRACE_MS);

const MIGRATION = ["0007_share_pages.sql", "0012_share_parts.sql", "0014_share_site_stats.sql"]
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
      const results: { results: T[] }[] = [];
      for (const stmt of statements) {
        const internal = stmt as unknown as { _sql: string; _values: unknown[] };
        const prepared = sqlite.prepare(internal._sql);
        if (/\bRETURNING\b/i.test(internal._sql) || /^\s*SELECT\b/i.test(internal._sql)) {
          results.push({ results: prepared.all(...(internal._values as never[])) as T[] });
        } else {
          prepared.run(...(internal._values as never[]));
          results.push({ results: [] });
        }
      }
      return results;
    },
  };

  const objects = new Map<string, StoredEntry>();
  const putObject = (key: string, data: string, uploaded = OLD, contentType = "image/png") => {
    objects.set(key, { bytes: textBytes(data), contentType, uploaded });
  };

  const store: ShareStore & ShareCleanupBucket = {
    async head(key: string) {
      const entry = objects.get(key);
      if (!entry) return null;
      return { httpMetadata: { contentType: entry.contentType }, checksums: entry.md5 ? { md5: entry.md5 } : undefined };
    },
    async get(key: string) {
      const entry = objects.get(key);
      if (!entry) return null;
      return {
        body: entry.bytes,
        httpMetadata: { contentType: entry.contentType },
        checksums: entry.md5 ? { md5: entry.md5 } : undefined,
      };
    },
    async put(key: string, value: ArrayBuffer | Uint8Array, options?: { httpMetadata?: { contentType?: string } }) {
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
  }) => {
    sqlite
      .prepare(
        `INSERT INTO shares (id, user_id, created_at, expires_at, status, platform, source_url, title, alt_text, parts, reports)
         VALUES (?, ?, ?, ?, ?, 'x', 'https://x.com/a/status/1', 't', 'alt', ?, ?)`
      )
      .run(
        opts.id,
        opts.user_id ?? "u1",
        NOW - 1000,
        opts.expires_at ?? NOW + SHARE_TTL_MS,
        opts.status ?? "live",
        opts.parts ?? 1,
        opts.reports ?? 0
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
    const row = sqlite.prepare("SELECT status, preserved, reports FROM shares WHERE id = ?").get(id) as
      | { status: string; preserved: number; reports: number }
      | undefined;
    return row ? { ...row } : undefined;
  };

  return { sqlite, db, store, objects, putObject, seedShare, seedReport, readText, getShare };
};

const A = "aaaaaaaa";
const B = "bbbbbbbb";

test("report-time quarantine copies single-part and multi-part shares into held/", async () => {
  const t = setup();
  t.putObject(shareKey(A, 1), "single-img", OLD, "image/jpeg");
  t.putObject(shareKey(B, 1), "part-1", OLD, "image/png");
  t.putObject(shareKey(B, 2), "part-2", OLD, "image/png");
  t.putObject(shareKey(B, 3), "part-3", OLD, "image/png");

  assert.equal(await quarantineShareImages(t.store, A, 1), 1);
  assert.equal(await quarantineShareImages(t.store, B, 3), 3);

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
  assert.deepEqual(t.getShare(A), { status: "removed", preserved: 1, reports: 0 });
});

test("dismiss and remove delete held/ copies from R2", async () => {
  const t = setup();
  t.seedShare({ id: A, status: "held", parts: 2, reports: 1 });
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
  t.seedShare({ id: A, status: "held", expires_at: NOW + DAY_MS, parts: 2, reports: 1 });
  t.seedReport("r1", A, "child-safety");
  t.putObject(heldKey(A, 1), "restored-1");
  t.putObject(heldKey(A, 2), "restored-2");

  const okRes = await runAdminActionCore(t.db, t.store, A, "restore", NOW);
  assert.equal(okRes.ok, true);
  assert.deepEqual(t.getShare(A), { status: "live", preserved: 0, reports: 0 });
  assert.equal(t.readText(shareKey(A, 1)), "restored-1");
  assert.equal(t.readText(shareKey(A, 2)), "restored-2");
  assert.equal(t.objects.has(heldKey(A, 1)), false);
  assert.equal(t.objects.has(heldKey(A, 2)), false);

  // Past-expiry held share -> rejected (409), marked expired, reports closed, held/ deleted.
  t.seedShare({ id: B, status: "held", expires_at: NOW - 1, parts: 1, reports: 1 });
  t.seedReport("r2", B, "child-safety");
  t.putObject(heldKey(B, 1), "expired-img");

  const expiredRes = await runAdminActionCore(t.db, t.store, B, "restore", NOW);
  assert.equal(expiredRes.ok, false);
  if (!expiredRes.ok) {
    assert.equal(expiredRes.status, 409);
  }
  assert.deepEqual(t.getShare(B), { status: "expired", preserved: 0, reports: 0 });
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
  assert.equal(t.objects.has(heldKey(B, 1)), false);
  assert.equal(t.objects.has(heldKey(C, 1)), true);
});

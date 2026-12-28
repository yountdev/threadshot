import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { DatabaseSync } from "node:sqlite";

import { startOfUtcDay } from "../src/lib/time.ts";
import {
  INSERT_SHARE_SQL,
  READ_SITE_STATS_SQL,
  RESERVE_SITE_STATS_SQL,
  SHARE_MAX_BYTES,
  SHARE_MAX_PARTS,
  SHARE_TTL_MS,
  SHARE_UPLOAD_WINDOW_MS,
  shareKey,
  type SiteStatsRow,
} from "../src/server/sharesCore.ts";
import {
  handleShareImageUpload,
  type UploadDb,
  type UploadDeps,
  type UploadObject,
  type UploadStatement,
  type UploadStore,
} from "../src/server/shareUpload.ts";

const SCHEMA = ["0001_accounts.sql", "0002_export_history.sql", "0007_share_pages.sql", "0012_share_parts.sql", "0013_share_site_stats.sql"]
  .map((name) => readFileSync(new URL(`../migrations/${name}`, import.meta.url), "utf8"))
  .join("\n");

const NOW = Date.UTC(2026, 11, 5, 12, 0);

const validPng = (size = 100) => {
  const bytes = new Uint8Array(Math.max(33, size));
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const view = new DataView(bytes.buffer);
  view.setUint32(8, 13);
  bytes.set([..."IHDR"].map((ch) => ch.charCodeAt(0)), 12);
  view.setUint32(16, 400);
  view.setUint32(20, 400);
  return bytes;
};

interface BoundOp {
  sql: string;
  values: unknown[];
}

const createSqliteDb = (sqlite: DatabaseSync): UploadDb => {
  const makeStmt = (sql: string, values: unknown[] = []): UploadStatement & { _op: BoundOp } => ({
    _op: { sql, values },
    bind(...next: unknown[]) {
      return makeStmt(sql, next);
    },
    async first<T>() {
      return (sqlite.prepare(sql).get(...(values as never[])) as T | undefined) ?? null;
    },
    async all<T>() {
      return { results: sqlite.prepare(sql).all(...(values as never[])) as T[] };
    },
    async run() {
      return sqlite.prepare(sql).run(...(values as never[]));
    },
  });

  return {
    prepare: (sql: string) => makeStmt(sql),
    async batch(statements: UploadStatement[]) {
      sqlite.exec("BEGIN");
      try {
        const out = statements.map((stmt) => {
          const { sql, values } = (stmt as UploadStatement & { _op: BoundOp })._op;
          const prepared = sqlite.prepare(sql);
          if (/\bRETURNING\b/i.test(sql) || /^\s*SELECT\b/i.test(sql)) {
            return { results: prepared.all(...(values as never[])) };
          }
          prepared.run(...(values as never[]));
          return { results: [] };
        });
        sqlite.exec("COMMIT");
        return out;
      } catch (error) {
        sqlite.exec("ROLLBACK");
        throw error;
      }
    },
  };
};

const createMemoryStore = (onPut?: (key: string) => void) => {
  const objects = new Map<string, { bytes: Uint8Array; md5: ArrayBuffer }>();
  const store: UploadStore = {
    async put(key, value) {
      const digest = createHash("md5").update(value).digest();
      const md5 = digest.buffer.slice(digest.byteOffset, digest.byteOffset + digest.byteLength);
      objects.set(key, { bytes: new Uint8Array(value), md5 });
      onPut?.(key);
      return { size: value.length, checksums: { md5 } } satisfies UploadObject;
    },
    async head(key) {
      const found = objects.get(key);
      return found ? { size: found.bytes.length, checksums: { md5: found.md5 } } : null;
    },
    async delete(keys) {
      for (const key of Array.isArray(keys) ? keys : [keys]) {
        objects.delete(key);
      }
    },
  };
  return { store, objects };
};

const setup = ({
  parts = 1,
  id = "aaaaaaaa",
  userId = "u1",
  createdAt = NOW,
  onPut,
  limit,
}: {
  parts?: number;
  id?: string;
  userId?: string;
  createdAt?: number;
  onPut?: (key: string) => void;
  limit?: UploadDeps["limit"];
} = {}) => {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec(SCHEMA);
  const dayStart = startOfUtcDay(createdAt);
  sqlite
    .prepare(INSERT_SHARE_SQL)
    .run(id, userId, null, createdAt, createdAt + SHARE_TTL_MS, "x", "https://x.com/a/status/1", "t", "alt", dayStart, parts);
  sqlite.prepare(RESERVE_SITE_STATS_SQL).run(id, dayStart, SHARE_MAX_BYTES * parts);

  const db = createSqliteDb(sqlite);
  const { store, objects } = createMemoryStore(onPut);
  let now = NOW;
  const calls: { name: "SHARE_LIMIT" | "SHARE_PART_LIMIT"; key: string }[] = [];
  const deps: UploadDeps = {
    db,
    userId,
    store,
    limit: async (name, key) => {
      calls.push({ name, key });
      return limit ? limit(name, key) : 0;
    },
    now: () => now,
  };
  const putPart = (part: number, bytes = validPng(200)) =>
    handleShareImageUpload(
      deps,
      id,
      new URL(`https://threadshot.app/api/me/shares/${id}/image?part=${part}`),
      new Request(`https://threadshot.app/api/me/shares/${id}/image?part=${part}`, {
        method: "PUT",
        headers: { "Content-Length": String(bytes.length), "Content-Type": "image/png" },
        body: bytes,
      })
    );
  const siteStats = () => sqlite.prepare(READ_SITE_STATS_SQL).get() as unknown as SiteStatsRow;
  const status = () => (sqlite.prepare("SELECT status FROM shares WHERE id = ?").get(id) as { status: string } | undefined)?.status;
  return { sqlite, objects, calls, putPart, siteStats, status, setNow: (ts: number) => (now = ts) };
};

test("secondary parts check SHARE_PART_LIMIT and return 429 when exhausted", async () => {
  let partCalls = 0;
  const harness = setup({
    parts: 4,
    limit: async (name) => {
      if (name === "SHARE_PART_LIMIT") {
        partCalls++;
        return partCalls > 2 ? 60 : 0;
      }
      return 0;
    },
  });

  assert.equal((await harness.putPart(2)).status, 200);
  assert.equal((await harness.putPart(3)).status, 200);
  const limited = await harness.putPart(4);
  assert.equal(limited.status, 429);
  assert.deepEqual(await limited.json(), { error: "Too many images at once. Try again in a minute." });
  assert.deepEqual(
    harness.calls.map((call) => call.name),
    ["SHARE_PART_LIMIT", "SHARE_PART_LIMIT", "SHARE_PART_LIMIT"]
  );
  // Part 4 was rejected before touching R2.
  assert.equal(harness.objects.has(shareKey("aaaaaaaa", 4)), false);
});

test("a full 20-part upload sequence succeeds and reconciles share_site_stats to actual bytes", async () => {
  const counts = { SHARE_LIMIT: 0, SHARE_PART_LIMIT: 0 };
  const harness = setup({
    parts: SHARE_MAX_PARTS,
    limit: async (name) => {
      counts[name]++;
      if (name === "SHARE_PART_LIMIT" && counts[name] > 40) return 60;
      if (name === "SHARE_LIMIT" && counts[name] > 10) return 60;
      return 0;
    },
  });

  assert.equal(harness.siteStats().stored_bytes, SHARE_MAX_BYTES * SHARE_MAX_PARTS);

  const bytes = validPng(500);
  for (let part = 2; part <= SHARE_MAX_PARTS; part++) {
    const res = await harness.putPart(part, bytes);
    assert.equal(res.status, 200);
  }
  const done = await harness.putPart(1, bytes);
  assert.equal(done.status, 200);
  assert.equal(counts.SHARE_PART_LIMIT, SHARE_MAX_PARTS - 1);
  assert.equal(counts.SHARE_LIMIT, 1);
  assert.equal(harness.status(), "live");
  assert.equal(harness.siteStats().stored_bytes, SHARE_MAX_PARTS * bytes.length);
});

test("addPart deletes the R2 object when the share is deleted, removed, missing, or expired during put", async () => {
  for (const scenario of ["deleted", "expired", "removed", "missing", "timed-out"] as const) {
    const harness = setup({
      parts: 3,
      onPut: () => {
        if (scenario === "missing") {
          harness.sqlite.prepare("DELETE FROM shares WHERE id = 'aaaaaaaa'").run();
        } else if (scenario === "timed-out") {
          harness.setNow(NOW + SHARE_UPLOAD_WINDOW_MS + 1);
        } else {
          harness.sqlite.prepare("UPDATE shares SET status = ? WHERE id = 'aaaaaaaa'").run(scenario);
        }
      },
    });
    const res = await harness.putPart(2);
    assert.equal(res.status, 404, scenario);
    assert.equal(harness.objects.has(shareKey("aaaaaaaa", 2)), false, `R2 object should be deleted for ${scenario}`);
  }
});

test("addPart preserves the R2 object when status transitions to uploading or live during put", async () => {
  for (const status of ["uploading", "live"] as const) {
    const harness = setup({
      parts: 3,
      onPut: () => {
        harness.sqlite.prepare("UPDATE shares SET status = ? WHERE id = 'aaaaaaaa'").run(status);
      },
    });
    const res = await harness.putPart(2);
    assert.equal(res.status, 404, status);
    assert.equal(harness.objects.has(shareKey("aaaaaaaa", 2)), true, `R2 object should be preserved for ${status}`);
  }
});

test("abandoning or blocking an upload immediately releases reserved bytes from share_site_stats", async () => {
  // Missing secondary part triggers giveUp.
  const t1 = setup({ parts: 3 });
  assert.equal(t1.siteStats().stored_bytes, SHARE_MAX_BYTES * 3);
  const missingRes = await t1.putPart(1);
  assert.equal(missingRes.status, 400);
  assert.equal(t1.status(), "deleted");
  assert.equal(t1.siteStats().stored_bytes, 0);

  // Blocked MD5 on secondary part triggers giveUp.
  const png = validPng(300);
  const md5 = createHash("md5").update(png).digest("hex");
  const t2 = setup({ parts: 2 });
  t2.sqlite.prepare("INSERT INTO share_blocks (kind, value, created_at, reason) VALUES ('md5', ?, ?, 'rules')").run(md5, NOW);
  const blockedPart = await t2.putPart(2, png);
  assert.equal(blockedPart.status, 422);
  assert.equal(t2.status(), "deleted");
  assert.equal(t2.siteStats().stored_bytes, 0);
  assert.equal(t2.objects.size, 0);

  // Blocked MD5 on final part 1 subtracts reserved bytes in finish's batch.
  const t3 = setup({ parts: 1 });
  t3.sqlite.prepare("INSERT INTO share_blocks (kind, value, created_at, reason) VALUES ('md5', ?, ?, 'rules')").run(md5, NOW);
  const blockedFinish = await t3.putPart(1, png);
  assert.equal(blockedFinish.status, 422);
  assert.equal(t3.status(), "deleted");
  assert.equal(t3.siteStats().stored_bytes, 0);
  assert.equal(t3.objects.size, 0);
});

test("finish does not double-decrement share_site_stats when share is concurrently deleted during put", async () => {
  const harness = setup({
    parts: 2,
    onPut: (key) => {
      if (key === shareKey("aaaaaaaa", 1)) {
        // Simulate concurrent DELETE while part 1 is uploading: already released bytes and marked deleted.
        harness.sqlite.prepare("UPDATE share_site_stats SET stored_bytes = 500000 WHERE id = 1").run();
        harness.sqlite.prepare("UPDATE shares SET status = 'deleted' WHERE id = 'aaaaaaaa'").run();
      }
    },
  });
  assert.equal((await harness.putPart(2)).status, 200);
  const res = await harness.putPart(1);
  assert.equal(res.status, 404);
  // Concurrent delete already adjusted stored_bytes to 500_000 (for other shares); finish must not touch it.
  assert.equal(harness.siteStats().stored_bytes, 500_000);
  assert.equal(harness.objects.size, 0);
});

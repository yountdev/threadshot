import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";

import { isAdminAction, runAdminAction, type ShareAdminBucket } from "../src/server/shareAdmin.ts";
import { UNDER_CHILD_SAFETY_SQL } from "../src/server/sharesCore.ts";

const MIGRATIONS = new URL("../migrations/", import.meta.url);
const NOW = Date.UTC(2026, 11, 20, 12, 0, 0);

const createSqlite = () => {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec("PRAGMA foreign_keys = ON");
  for (const file of readdirSync(MIGRATIONS).filter((name) => name.endsWith(".sql")).sort()) {
    sqlite.exec(readFileSync(new URL(file, MIGRATIONS), "utf8"));
  }
  return sqlite;
};

interface BoundStmt {
  sql: string;
  values: unknown[];
  first: <T = Record<string, unknown>>() => Promise<T | null>;
  all: <T = Record<string, unknown>>() => Promise<{ results: T[] }>;
  run: () => Promise<{ success: true; meta: { changes: number }; results: unknown[] }>;
}

const createD1 = (sqlite: DatabaseSync, options?: { failBatch?: boolean }) => {
  const runStmt = (stmt: BoundStmt) => {
    const trimmed = stmt.sql.trim().toUpperCase();
    const returnsRows = trimmed.startsWith("SELECT") || trimmed.includes("RETURNING");
    const prepared = sqlite.prepare(stmt.sql);
    if (returnsRows) {
      const results = prepared.all(...(stmt.values as never[]));
      return { success: true as const, results, meta: { changes: results.length } };
    }
    const info = prepared.run(...(stmt.values as never[]));
    return { success: true as const, results: [] as unknown[], meta: { changes: Number(info.changes) } };
  };

  const makeBound = (sql: string, values: unknown[]): BoundStmt => ({
    sql,
    values,
    async first<T = Record<string, unknown>>() {
      const row = sqlite.prepare(sql).get(...(values as never[]));
      return (row as T | undefined) ?? null;
    },
    async all<T = Record<string, unknown>>() {
      return { results: sqlite.prepare(sql).all(...(values as never[])) as T[] };
    },
    async run() {
      return runStmt({ sql, values } as BoundStmt);
    },
  });

  return {
    prepare(sql: string) {
      return {
        bind: (...values: unknown[]) => makeBound(sql, values),
        ...makeBound(sql, []),
      };
    },
    async batch(statements: BoundStmt[]) {
      if (options?.failBatch) {
        throw new Error("D1 batch failed");
      }
      sqlite.exec("BEGIN");
      try {
        const results = statements.map((stmt) => runStmt(stmt));
        sqlite.exec("COMMIT");
        return results;
      } catch (error) {
        sqlite.exec("ROLLBACK");
        throw error;
      }
    },
  } as unknown as D1Database;
};

interface StoredObject {
  bytes: Uint8Array;
  contentType: string;
  md5?: Uint8Array;
}

const createBucket = (initial: Record<string, StoredObject> = {}) => {
  const objects = new Map<string, StoredObject>(Object.entries(initial));
  const bucket: ShareAdminBucket = {
    async get(key) {
      const item = objects.get(key);
      if (!item) {
        return null;
      }
      return {
        body: new ReadableStream({
          start(controller) {
            controller.enqueue(item.bytes);
            controller.close();
          },
        }),
        httpMetadata: { contentType: item.contentType },
        checksums: item.md5 ? { md5: item.md5.buffer as ArrayBuffer } : undefined,
      };
    },
    async put(key, value, options) {
      objects.set(key, {
        bytes: new Uint8Array(value),
        contentType: options?.httpMetadata?.contentType ?? "image/png",
      });
    },
    async head(key) {
      const item = objects.get(key);
      if (!item) {
        return null;
      }
      return {
        checksums: item.md5 ? { md5: item.md5.buffer as ArrayBuffer } : undefined,
      };
    },
    async delete(keys) {
      for (const key of keys) {
        objects.delete(key);
      }
    },
  };
  return { bucket, objects };
};

interface ShareSeed {
  id: string;
  userId?: string;
  status?: string;
  md5?: string | null;
  reports?: number;
  parts?: number;
}

const insertShare = (sqlite: DatabaseSync, seed: ShareSeed) => {
  sqlite
    .prepare(
      `INSERT INTO shares (id, user_id, created_at, expires_at, status, platform, source_url, title, alt_text, md5, reports, parts)
       VALUES (?, ?, ?, ?, ?, 'x', 'https://x.com/a/status/1', 'title', 'alt', ?, ?, ?)`
    )
    .run(
      seed.id,
      seed.userId ?? "u1",
      NOW - 10_000,
      NOW + 100_000,
      seed.status ?? "live",
      seed.md5 ?? null,
      seed.reports ?? 0,
      seed.parts ?? 1
    );
};

const insertReport = (
  sqlite: DatabaseSync,
  id: string,
  shareId: string,
  reason = "spam",
  reporter = `rep-${id}`
) => {
  sqlite
    .prepare("INSERT INTO share_reports (id, share_id, created_at, reason, reporter) VALUES (?, ?, ?, ?, ?)")
    .run(id, shareId, NOW - 5_000, reason, reporter);
};

test("isAdminAction validates all six actions and rejects unknown values", () => {
  for (const action of ["restore", "dismiss", "remove", "remove-csam", "block-user", "unblock-user"]) {
    assert.equal(isAdminAction(action), true);
  }
  assert.equal(isAdminAction("delete"), false);
  assert.equal(isAdminAction(null), false);
});

test("runAdminAction returns 404 when the share does not exist", async () => {
  const sqlite = createSqlite();
  const res = await runAdminAction(createD1(sqlite), "aaaaaaaa", "restore", NOW);
  assert.deepEqual(res, { ok: false, status: 404, error: "No link with that id." });
});

test("restore puts a held or live link back up and closes its open reports", async () => {
  const sqlite = createSqlite();
  const { bucket } = createBucket({
    "shares/held0001": { bytes: new Uint8Array([1, 2, 3]), contentType: "image/png" },
  });
  insertShare(sqlite, { id: "held0001", status: "held", reports: 3 });
  insertReport(sqlite, "r1", "held0001", "child-safety");
  insertReport(sqlite, "r2", "held0001", "spam");

  const res = await runAdminAction(createD1(sqlite), "held0001", "restore", NOW, bucket);
  assert.deepEqual(res, { ok: true, message: "Link restored and its reports closed." });

  const share = sqlite.prepare("SELECT status, reports, restored_at FROM shares WHERE id = 'held0001'").get() as {
    status: string;
    reports: number;
    restored_at: number;
  };
  assert.deepEqual({ ...share }, { status: "live", reports: 0, restored_at: NOW });

  const open = sqlite
    .prepare("SELECT COUNT(*) AS count FROM share_reports WHERE share_id = 'held0001' AND resolved_at IS NULL")
    .get() as { count: number };
  assert.equal(open.count, 0);
});

test("restore returns a recoverable error and keeps hold and reports intact when storage is unavailable", async () => {
  const sqlite = createSqlite();
  insertShare(sqlite, { id: "held0002", status: "held", reports: 2 });
  insertReport(sqlite, "r1", "held0002", "child-safety");
  insertReport(sqlite, "r2", "held0002", "spam");

  const res = await runAdminAction(createD1(sqlite), "held0002", "restore", NOW, null);
  assert.equal(res.ok, false);
  if (!res.ok) {
    assert.equal(res.status, 503);
    assert.match(res.error, /storage is unavailable/i);
  }

  const share = sqlite
    .prepare(`SELECT status, reports, restored_at, (${UNDER_CHILD_SAFETY_SQL}) AS cs_hold FROM shares WHERE id = 'held0002'`)
    .get() as { status: string; reports: number; restored_at: number | null; cs_hold: number };
  assert.deepEqual({ ...share }, { status: "held", reports: 2, restored_at: null, cs_hold: 1 });

  const open = sqlite
    .prepare("SELECT COUNT(*) AS count FROM share_reports WHERE share_id = 'held0002' AND resolved_at IS NULL")
    .get() as { count: number };
  assert.equal(open.count, 2);
});

test("failed restore does NOT close open reports or clear child-safety holds", async () => {
  const sqlite = createSqlite();
  const nonRestorable = ["removed", "deleted", "expired", "pending", "uploading"] as const;

  for (const [index, status] of nonRestorable.entries()) {
    const shareId = `nonres0${index}`;
    insertShare(sqlite, { id: shareId, status, reports: 2 });
    insertReport(sqlite, `cs-${index}`, shareId, "child-safety", `rep-cs-${index}`);
    insertReport(sqlite, `sp-${index}`, shareId, "spam", `rep-sp-${index}`);

    const res = await runAdminAction(createD1(sqlite), shareId, "restore", NOW);
    assert.deepEqual(res, { ok: false, status: 409, error: "Only a live or held link can be restored." });

    const row = sqlite
      .prepare(`SELECT status, reports, restored_at, (${UNDER_CHILD_SAFETY_SQL}) AS cs_hold FROM shares WHERE id = ?`)
      .get(shareId) as { status: string; reports: number; restored_at: number | null; cs_hold: number };
    assert.deepEqual(
      { ...row },
      { status, reports: 2, restored_at: null, cs_hold: 1 },
      `failed restore on status=${status} must preserve status, report count, and child-safety hold`
    );

    const openReports = sqlite
      .prepare("SELECT COUNT(*) AS n FROM share_reports WHERE share_id = ? AND resolved_at IS NULL")
      .get(shareId) as { n: number };
    assert.equal(openReports.n, 2, `failed restore on status=${status} must leave all open reports unresolved`);
  }
});

test("dismiss closes open reports and resets report count without changing share status", async () => {
  const sqlite = createSqlite();
  insertShare(sqlite, { id: "dism0001", status: "held", reports: 2 });
  insertReport(sqlite, "r1", "dism0001", "spam");

  const res = await runAdminAction(createD1(sqlite), "dism0001", "dismiss", NOW);
  assert.deepEqual(res, { ok: true, message: "Reports closed." });

  const share = sqlite.prepare("SELECT status, reports FROM shares WHERE id = 'dism0001'").get() as {
    status: string;
    reports: number;
  };
  assert.deepEqual({ ...share }, { status: "held", reports: 0 });
  const open = sqlite
    .prepare("SELECT COUNT(*) AS n FROM share_reports WHERE share_id = 'dism0001' AND resolved_at IS NULL")
    .get() as { n: number };
  assert.equal(open.n, 0);
});

test("remove blocks all part MD5s, cascades to same-MD5 shares (except child-safety held), and deletes images", async () => {
  const sqlite = createSqlite();
  const part2Md5 = new Uint8Array([0xaa, 0xbb, 0xcc, 0xdd]);
  const { bucket, objects } = createBucket({
    "shares/rem00001": { bytes: new Uint8Array([1]), contentType: "image/png" },
    "shares/rem00001/2": { bytes: new Uint8Array([2]), contentType: "image/png", md5: part2Md5 },
    "shares/same0001": { bytes: new Uint8Array([1]), contentType: "image/png" },
    "shares/csam0001": { bytes: new Uint8Array([1]), contentType: "image/png" },
  });

  insertShare(sqlite, { id: "rem00001", userId: "u1", status: "live", md5: "11223344", reports: 1, parts: 2 });
  insertReport(sqlite, "r-main", "rem00001", "spam");

  insertShare(sqlite, { id: "same0001", userId: "u2", status: "live", md5: "11223344", reports: 1 });
  insertReport(sqlite, "r-same", "same0001", "spam");

  // Same MD5 but under child-safety hold: must NOT be auto-removed so it can be preserved separately
  insertShare(sqlite, { id: "csam0001", userId: "u3", status: "held", md5: "11223344", reports: 1 });
  insertReport(sqlite, "r-cs", "csam0001", "child-safety");

  const res = await runAdminAction(createD1(sqlite), "rem00001", "remove", NOW, bucket);
  assert.deepEqual(res, { ok: true, message: "Removed. The same image can't be shared again." });

  const statuses = sqlite.prepare("SELECT id, status, removed_reason FROM shares ORDER BY id").all() as {
    id: string;
    status: string;
    removed_reason: string | null;
  }[];
  assert.deepEqual(
    statuses.map((row) => ({ ...row })),
    [
      { id: "csam0001", status: "held", removed_reason: null },
      { id: "rem00001", status: "removed", removed_reason: "rules" },
      { id: "same0001", status: "removed", removed_reason: "same image" },
    ]
  );

  const blocks = sqlite.prepare("SELECT kind, value, reason FROM share_blocks ORDER BY value").all() as {
    kind: string;
    value: string;
    reason: string;
  }[];
  assert.deepEqual(
    blocks.map((row) => ({ ...row })),
    [
      { kind: "md5", value: "11223344", reason: "rules" },
      { kind: "md5", value: "aabbccdd", reason: "rules" },
    ]
  );

  // Public images for rem00001 (both parts) and same0001 deleted; csam0001 image kept
  assert.deepEqual([...objects.keys()], ["shares/csam0001"]);

  // Reports on rem00001 and same0001 resolved; csam0001 report remains open
  const open = sqlite.prepare("SELECT share_id FROM share_reports WHERE resolved_at IS NULL").all() as { share_id: string }[];
  assert.deepEqual(open.map((row) => row.share_id), ["csam0001"]);
});

test("remove-csam preserves all parts, blocks user & MD5s, removes other user shares, and cleans up preserved copies on DB failure", async () => {
  const sqlite = createSqlite();
  const { bucket, objects } = createBucket({
    "shares/cs000001": { bytes: new Uint8Array([10, 20]), contentType: "image/jpeg" },
    "shares/cs000001/2": {
      bytes: new Uint8Array([30, 40]),
      contentType: "image/png",
      md5: new Uint8Array([0xaa, 0xbb]),
    },
    "shares/u1other1": { bytes: new Uint8Array([50]), contentType: "image/png" },
  });

  bucket.head = async () => {
    throw new Error("Preservation should reuse the checksums from get or put");
  };
  insertShare(sqlite, { id: "cs000001", userId: "u1", status: "held", md5: "deadbeef", reports: 1, parts: 2 });
  insertReport(sqlite, "r1", "cs000001", "child-safety");
  insertShare(sqlite, { id: "u1other1", userId: "u1", status: "live", md5: "cafebabe" });

  // First test DB batch failure rolls back preserved R2 copies
  await assert.rejects(() => runAdminAction(createD1(sqlite, { failBatch: true }), "cs000001", "remove-csam", NOW, bucket));
  assert.deepEqual(
    [...objects.keys()].filter((key) => key.startsWith("preserved/")),
    []
  );

  // Now succeed
  const res = await runAdminAction(createD1(sqlite), "cs000001", "remove-csam", NOW, bucket);
  assert.deepEqual(res, {
    ok: true,
    message: "Removed, image preserved, account blocked. Now file a CyberTipline report.",
  });

  const main = sqlite
    .prepare("SELECT status, removed_reason, preserved, preserved_prefix FROM shares WHERE id = 'cs000001'")
    .get() as {
    status: string;
    removed_reason: string;
    preserved: number;
    preserved_prefix: string | null;
  };
  assert.ok(main.preserved_prefix, "expected committed preserved_prefix");
  assert.deepEqual(
    { status: main.status, removed_reason: main.removed_reason, preserved: main.preserved },
    { status: "removed", removed_reason: "child-safety", preserved: 1 }
  );

  const other = sqlite.prepare("SELECT status, removed_reason FROM shares WHERE id = 'u1other1'").get() as {
    status: string;
    removed_reason: string;
  };
  assert.deepEqual({ ...other }, { status: "removed", removed_reason: "account blocked" });

  // Preserved copies exist under the committed prefix; public shares are deleted
  const part1Key = `preserved/cs000001/${main.preserved_prefix}/1`;
  const part2Key = `preserved/cs000001/${main.preserved_prefix}/2`;
  assert.deepEqual([...objects.keys()].sort(), [part1Key, part2Key]);
  assert.equal(objects.get(part1Key)?.contentType, "image/jpeg");

  // User and MD5 are blocked
  const blocks = sqlite.prepare("SELECT kind, value FROM share_blocks ORDER BY kind, value").all() as {
    kind: string;
    value: string;
  }[];
  assert.deepEqual(
    blocks.map((row) => ({ ...row })),
    [
      { kind: "md5", value: "aabb" },
      { kind: "md5", value: "deadbeef" },
      { kind: "user", value: "u1" },
    ]
  );

  // remove-csam when no image is left reports that clearly
  insertShare(sqlite, { id: "cs000002", userId: "u2", status: "held" });
  const noImgRes = await runAdminAction(createD1(sqlite), "cs000002", "remove-csam", NOW, bucket);
  assert.deepEqual(noImgRes, {
    ok: true,
    message:
      "Removed and account blocked, but there was no image left to preserve. Say so in your CyberTipline report.",
  });
});

test("block-user and unblock-user manage user blocks and take down non-child-safety shares", async () => {
  const sqlite = createSqlite();
  const { bucket, objects } = createBucket({
    "shares/blk00001": { bytes: new Uint8Array([1]), contentType: "image/png" },
    "shares/blk00002": { bytes: new Uint8Array([2]), contentType: "image/png" },
    "shares/blkcs001": { bytes: new Uint8Array([3]), contentType: "image/png" },
  });

  insertShare(sqlite, { id: "blk00001", userId: "u-bad", status: "live", reports: 1 });
  insertReport(sqlite, "rb1", "blk00001", "spam");
  insertShare(sqlite, { id: "blk00002", userId: "u-bad", status: "pending" });
  insertShare(sqlite, { id: "blkcs001", userId: "u-bad", status: "held", reports: 1 });
  insertReport(sqlite, "rb2", "blkcs001", "child-safety");
  sqlite
    .prepare("INSERT INTO share_blocks (kind, value, created_at, reason) VALUES ('md5', 'keepme', ?, 'rules')")
    .run(NOW);

  const blockRes = await runAdminAction(createD1(sqlite), "blk00001", "block-user", NOW, bucket);
  assert.deepEqual(blockRes, { ok: true, message: "Account blocked; 2 link(s) taken down." });

  assert.equal(
    (sqlite.prepare("SELECT status FROM shares WHERE id = 'blk00001'").get() as { status: string }).status,
    "removed"
  );
  assert.equal(
    (sqlite.prepare("SELECT status FROM shares WHERE id = 'blk00002'").get() as { status: string }).status,
    "removed"
  );
  assert.equal(
    (sqlite.prepare("SELECT status FROM shares WHERE id = 'blkcs001'").get() as { status: string }).status,
    "held"
  );
  assert.deepEqual([...objects.keys()], ["shares/blkcs001"]);

  // Unblocking removes only the user block, keeping MD5 blocks intact
  const unblockRes = await runAdminAction(createD1(sqlite), "blk00001", "unblock-user", NOW, bucket);
  assert.deepEqual(unblockRes, { ok: true, message: "Account can make links again." });

  const remainingBlocks = sqlite.prepare("SELECT kind, value FROM share_blocks").all() as {
    kind: string;
    value: string;
  }[];
  assert.deepEqual(
    remainingBlocks.map((row) => ({ ...row })),
    [{ kind: "md5", value: "keepme" }]
  );
});

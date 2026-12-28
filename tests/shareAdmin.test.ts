import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";
import { DatabaseSync } from "node:sqlite";

import {
  isAdminAction,
  runAdminAction,
  type ShareAdminBoundStatement,
  type ShareAdminDb,
  type ShareAdminStore,
} from "../src/server/shareAdminCore.ts";
import { SHARE_TTL_MS, UNDER_CHILD_SAFETY_SQL } from "../src/server/sharesCore.ts";

const NOW = Date.UTC(2026, 11, 1, 12, 0);

const MIGRATIONS_DIR = new URL("../migrations/", import.meta.url);
const MIGRATION_FILES = readdirSync(MIGRATIONS_DIR)
  .filter((name) => name.endsWith(".sql"))
  .sort();

const ALL_MIGRATIONS = MIGRATION_FILES.map((name) =>
  readFileSync(new URL(name, MIGRATIONS_DIR), "utf8")
).join("\n");

const hexToBytes = (hex: string): ArrayBuffer => {
  const bytes = new Uint8Array(hex.length / 2);
  for (let i = 0; i < bytes.length; i++) {
    bytes[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return bytes.buffer;
};

interface ShareSeed {
  id: string;
  user_id?: string;
  status?: string;
  created_at?: number;
  expires_at?: number;
  md5?: string | null;
  reports?: number;
  removed_at?: number | null;
  removed_reason?: string | null;
  preserved?: number;
  restored_at?: number | null;
  parts?: number;
}

interface ReportSeed {
  id: string;
  share_id: string;
  reason?: string;
  reporter?: string;
  created_at?: number;
  resolved_at?: number | null;
}

interface BlockSeed {
  kind: "user" | "md5";
  value: string;
  created_at?: number;
  reason?: string | null;
}

interface StoredObject {
  bytes: Uint8Array;
  contentType: string;
  md5?: ArrayBuffer;
}

interface TestStatement extends ShareAdminBoundStatement {
  executeAll(): unknown[];
}

const setup = (options: {
  shares?: ShareSeed[];
  reports?: ReportSeed[];
  blocks?: BlockSeed[];
  objects?: Record<string, { data: string; contentType?: string; md5Hex?: string }>;
} = {}) => {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec("PRAGMA foreign_keys = ON;");
  sqlite.exec(ALL_MIGRATIONS);

  const insertShare = sqlite.prepare(
    `INSERT INTO shares (
       id, user_id, created_at, expires_at, status, platform, source_url, title, alt_text,
       md5, reports, removed_at, removed_reason, preserved, restored_at, parts
     ) VALUES (?, ?, ?, ?, ?, 'x', 'https://x.com/a/status/1', 't', 'alt', ?, ?, ?, ?, ?, ?, ?)`
  );
  for (const seed of options.shares ?? []) {
    insertShare.run(
      seed.id,
      seed.user_id ?? "u1",
      seed.created_at ?? NOW - 10_000,
      seed.expires_at ?? NOW + SHARE_TTL_MS,
      seed.status ?? "live",
      seed.md5 ?? null,
      seed.reports ?? 0,
      seed.removed_at ?? null,
      seed.removed_reason ?? null,
      seed.preserved ?? 0,
      seed.restored_at ?? null,
      seed.parts ?? 1
    );
  }

  const insertReport = sqlite.prepare(
    `INSERT INTO share_reports (id, share_id, created_at, reason, reporter, resolved_at)
     VALUES (?, ?, ?, ?, ?, ?)`
  );
  for (const seed of options.reports ?? []) {
    insertReport.run(
      seed.id,
      seed.share_id,
      seed.created_at ?? NOW - 5_000,
      seed.reason ?? "spam",
      seed.reporter ?? `rep-${seed.id}`,
      seed.resolved_at ?? null
    );
  }

  const insertBlock = sqlite.prepare(
    `INSERT INTO share_blocks (kind, value, created_at, reason) VALUES (?, ?, ?, ?)`
  );
  for (const seed of options.blocks ?? []) {
    insertBlock.run(seed.kind, seed.value, seed.created_at ?? NOW - 5_000, seed.reason ?? "rules");
  }

  let failNextBatch: Error | null = null;

  const db: ShareAdminDb<TestStatement> = {
    prepare: (sql: string) => ({
      bind: (...values: unknown[]): TestStatement => ({
        async first<Row>() {
          const row = sqlite.prepare(sql).get(...(values as never[]));
          return (row as Row | undefined) ?? null;
        },
        async run() {
          return sqlite.prepare(sql).run(...(values as never[]));
        },
        executeAll() {
          return sqlite.prepare(sql).all(...(values as never[]));
        },
      }),
    }),
    async batch(statements: TestStatement[]) {
      if (failNextBatch) {
        const error = failNextBatch;
        failNextBatch = null;
        throw error;
      }
      sqlite.exec("BEGIN");
      try {
        const results = statements.map((statement) => ({ results: statement.executeAll() }));
        sqlite.exec("COMMIT");
        return results;
      } catch (error) {
        sqlite.exec("ROLLBACK");
        throw error;
      }
    },
  };

  const objects = new Map<string, StoredObject>();
  for (const [key, entry] of Object.entries(options.objects ?? {})) {
    objects.set(key, {
      bytes: new TextEncoder().encode(entry.data),
      contentType: entry.contentType ?? "image/png",
      md5: entry.md5Hex ? hexToBytes(entry.md5Hex) : undefined,
    });
  }

  const store: ShareAdminStore = {
    async get(key: string) {
      const entry = objects.get(key);
      if (!entry) {
        return null;
      }
      return {
        body: entry.bytes,
        httpMetadata: { contentType: entry.contentType },
      };
    },
    async put(key: string, value: ArrayBuffer, putOptions?: { httpMetadata?: { contentType?: string } }) {
      objects.set(key, {
        bytes: new Uint8Array(value),
        contentType: putOptions?.httpMetadata?.contentType ?? "image/png",
      });
    },
    async head(key: string) {
      const entry = objects.get(key);
      if (!entry) {
        return null;
      }
      return {
        checksums: entry.md5 ? { md5: entry.md5 } : undefined,
      };
    },
    async delete(keys: string[]) {
      assert.ok(keys.length <= 1000);
      for (const key of keys) {
        objects.delete(key);
      }
    },
  };

  const getShare = (id: string) =>
    sqlite
      .prepare("SELECT status, reports, removed_at, removed_reason, preserved, restored_at FROM shares WHERE id = ?")
      .get(id) as {
      status: string;
      reports: number;
      removed_at: number | null;
      removed_reason: string | null;
      preserved: number;
      restored_at: number | null;
    };

  const getReports = (shareId: string) =>
    (
      sqlite
        .prepare("SELECT id, reason, resolved_at FROM share_reports WHERE share_id = ? ORDER BY id")
        .all(shareId) as Array<{ id: string; reason: string; resolved_at: number | null }>
    ).map((row) => ({ ...row }));

  const underChildSafety = (id: string) =>
    (
      sqlite
        .prepare(`SELECT ${UNDER_CHILD_SAFETY_SQL} AS held FROM shares WHERE id = ?`)
        .get(id) as { held: number }
    ).held;

  const getBlocks = () =>
    (
      sqlite
        .prepare("SELECT kind, value, reason FROM share_blocks ORDER BY kind, value")
        .all() as Array<{ kind: string; value: string; reason: string | null }>
    ).map((row) => ({ ...row }));

  return {
    db,
    store,
    objects,
    getShare,
    getReports,
    underChildSafety,
    getBlocks,
    setFailNextBatch: (error: Error) => {
      failNextBatch = error;
    },
  };
};

const A = "aaaaaaaa";
const B = "bbbbbbbb";
const C = "cccccccc";
const D = "dddddddd";

test("applies all 12 migrations with foreign keys enabled", () => {
  assert.equal(MIGRATION_FILES.length, 12);
  const harness = setup({ shares: [{ id: A }] });
  assert.equal(harness.getShare(A).status, "live");
});

test("isAdminAction validates known moderation actions", () => {
  for (const action of ["restore", "dismiss", "remove", "remove-csam", "block-user", "unblock-user"]) {
    assert.equal(isAdminAction(action), true);
  }
  assert.equal(isAdminAction("delete"), false);
  assert.equal(isAdminAction(""), false);
  assert.equal(isAdminAction(null), false);
  assert.equal(isAdminAction(42), false);
});

test("returns 404 when the share does not exist", async () => {
  const harness = setup();
  const result = await runAdminAction(harness.db, harness.store, A, "restore", NOW);
  assert.deepEqual(result, { ok: false, status: 404, error: "No link with that id." });
});

test("restore on deleted, expired, or removed shares returns 409 and keeps open child-safety holds", async () => {
  for (const status of ["deleted", "expired", "removed"] as const) {
    const harness = setup({
      shares: [{ id: A, status, reports: 1, expires_at: NOW + SHARE_TTL_MS }],
      reports: [{ id: "r1", share_id: A, reason: "child-safety", resolved_at: null }],
    });

    const result = await runAdminAction(harness.db, harness.store, A, "restore", NOW);
    assert.deepEqual(result, { ok: false, status: 409, error: "Only a live or held link can be restored." });

    const share = harness.getShare(A);
    assert.equal(share.status, status);
    assert.equal(share.reports, 1);
    assert.equal(share.restored_at, null);
    assert.deepEqual(harness.getReports(A), [{ id: "r1", reason: "child-safety", resolved_at: null }]);
    assert.equal(harness.underChildSafety(A), 1);
  }
});

test("restore on expired held shares returns 409 without changing status or closing reports", async () => {
  for (const expiresAt of [NOW - 1, NOW]) {
    const harness = setup({
      shares: [{ id: A, status: "held", reports: 2, expires_at: expiresAt }],
      reports: [
        { id: "r1", share_id: A, reason: "child-safety", resolved_at: null },
        { id: "r2", share_id: A, reason: "spam", resolved_at: null },
      ],
    });

    const result = await runAdminAction(harness.db, harness.store, A, "restore", NOW);
    assert.deepEqual(result, { ok: false, status: 409, error: "Only a live or held link can be restored." });

    const share = harness.getShare(A);
    assert.equal(share.status, "held");
    assert.equal(share.reports, 2);
    assert.equal(share.restored_at, null);
    assert.deepEqual(harness.getReports(A), [
      { id: "r1", reason: "child-safety", resolved_at: null },
      { id: "r2", reason: "spam", resolved_at: null },
    ]);
    assert.equal(harness.underChildSafety(A), 1);
  }
});

test("restore on non-expired held or live shares restores to live, clears reports, and closes open reports", async () => {
  for (const status of ["held", "live"] as const) {
    const priorResolved = NOW - 60_000;
    const harness = setup({
      shares: [{ id: A, status, reports: 3, expires_at: NOW + 1 }],
      reports: [
        { id: "r1", share_id: A, reason: "child-safety", resolved_at: null },
        { id: "r2", share_id: A, reason: "spam", resolved_at: priorResolved },
      ],
    });

    const result = await runAdminAction(harness.db, harness.store, A, "restore", NOW);
    assert.deepEqual(result, { ok: true, message: "Link restored and its reports closed." });

    const share = harness.getShare(A);
    assert.equal(share.status, "live");
    assert.equal(share.reports, 0);
    assert.equal(share.restored_at, NOW);
    assert.deepEqual(harness.getReports(A), [
      { id: "r1", reason: "child-safety", resolved_at: NOW },
      { id: "r2", reason: "spam", resolved_at: priorResolved },
    ]);
    assert.equal(harness.underChildSafety(A), 0);
  }
});

test("dismiss closes open reports and resets report count without changing status", async () => {
  const harness = setup({
    shares: [{ id: A, status: "held", reports: 2 }],
    reports: [
      { id: "r1", share_id: A, reason: "harassment", resolved_at: null },
      { id: "r2", share_id: A, reason: "spam", resolved_at: null },
    ],
  });

  const result = await runAdminAction(harness.db, harness.store, A, "dismiss", NOW);
  assert.deepEqual(result, { ok: true, message: "Reports closed." });

  const share = harness.getShare(A);
  assert.equal(share.status, "held");
  assert.equal(share.reports, 0);
  assert.deepEqual(harness.getReports(A), [
    { id: "r1", reason: "harassment", resolved_at: NOW },
    { id: "r2", reason: "spam", resolved_at: NOW },
  ]);
});

test("remove blocks all part MD5s, cascades same-image removals, skips child-safety holds, and deletes images", async () => {
  const md5Part1 = "11111111111111111111111111111111";
  const md5Part2 = "22222222222222222222222222222222";
  const harness = setup({
    shares: [
      { id: A, user_id: "u1", status: "live", md5: md5Part1, reports: 1, parts: 2 },
      { id: B, user_id: "u2", status: "live", md5: md5Part1, reports: 1, parts: 1 },
      { id: C, user_id: "u3", status: "held", md5: md5Part1, reports: 1, parts: 1 },
      { id: D, user_id: "u4", status: "live", md5: "99999999999999999999999999999999", parts: 1 },
    ],
    reports: [
      { id: "r1", share_id: A, reason: "copyright" },
      { id: "r2", share_id: B, reason: "spam" },
      { id: "r3", share_id: C, reason: "child-safety" },
    ],
    objects: {
      [`shares/${A}`]: { data: "img-a-1", md5Hex: md5Part1 },
      [`shares/${A}/2`]: { data: "img-a-2", md5Hex: md5Part2 },
      [`shares/${B}`]: { data: "img-b-1", md5Hex: md5Part1 },
      [`shares/${C}`]: { data: "img-c-1", md5Hex: md5Part1 },
      [`shares/${D}`]: { data: "img-d-1" },
    },
  });

  const result = await runAdminAction(harness.db, harness.store, A, "remove", NOW);
  assert.deepEqual(result, { ok: true, message: "Removed. The same image can't be shared again." });

  assert.equal(harness.getShare(A).status, "removed");
  assert.equal(harness.getShare(A).removed_reason, "rules");
  assert.equal(harness.getShare(A).preserved, 0);
  assert.equal(harness.getShare(B).status, "removed");
  assert.equal(harness.getShare(B).removed_reason, "same image");
  // Share C has an open child-safety report, so same-image cascade must not remove it.
  assert.equal(harness.getShare(C).status, "held");
  assert.equal(harness.getShare(D).status, "live");

  assert.equal(harness.getReports(A)[0].resolved_at, NOW);
  assert.equal(harness.getReports(B)[0].resolved_at, NOW);
  assert.equal(harness.getReports(C)[0].resolved_at, null);

  assert.deepEqual(harness.getBlocks(), [
    { kind: "md5", value: md5Part1, reason: "rules" },
    { kind: "md5", value: md5Part2, reason: "rules" },
  ]);
  assert.deepEqual([...harness.objects.keys()].sort(), [`shares/${C}`, `shares/${D}`]);
});

test("remove-csam preserves multi-part images, blocks part MD5s and user, and cascades while respecting child-safety holds", async () => {
  const md5Part1 = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
  const md5Part2 = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
  const harness = setup({
    shares: [
      { id: A, user_id: "u1", status: "held", md5: md5Part1, reports: 1, parts: 2 },
      { id: B, user_id: "u1", status: "live", md5: "cccccccccccccccccccccccccccccccc", reports: 1, parts: 1 },
      { id: C, user_id: "u1", status: "held", md5: "dddddddddddddddddddddddddddddddd", reports: 1, parts: 1 },
      { id: D, user_id: "u2", status: "live", md5: md5Part1, reports: 1, parts: 1 },
    ],
    reports: [
      { id: "r1", share_id: A, reason: "child-safety" },
      { id: "r2", share_id: B, reason: "spam" },
      { id: "r3", share_id: C, reason: "child-safety" },
      { id: "r4", share_id: D, reason: "other" },
    ],
    objects: {
      [`shares/${A}`]: { data: "csam-1", contentType: "image/jpeg", md5Hex: md5Part1 },
      [`shares/${A}/2`]: { data: "csam-2", contentType: "image/png", md5Hex: md5Part2 },
      [`shares/${B}`]: { data: "u1-other" },
      [`shares/${C}`]: { data: "u1-held-csam" },
      [`shares/${D}`]: { data: "same-img-other-user", md5Hex: md5Part1 },
    },
  });

  const result = await runAdminAction(harness.db, harness.store, A, "remove-csam", NOW);
  assert.deepEqual(result, {
    ok: true,
    message: "Removed, image preserved, account blocked. Now file a CyberTipline report.",
  });

  assert.equal(harness.getShare(A).status, "removed");
  assert.equal(harness.getShare(A).removed_reason, "child-safety");
  assert.equal(harness.getShare(A).preserved, 1);
  assert.equal(harness.getShare(B).status, "removed");
  assert.equal(harness.getShare(B).removed_reason, "account blocked");
  assert.equal(harness.getShare(C).status, "held");
  assert.equal(harness.getShare(D).status, "removed");
  assert.equal(harness.getShare(D).removed_reason, "same image");

  assert.equal(harness.getReports(A)[0].resolved_at, NOW);
  assert.equal(harness.getReports(B)[0].resolved_at, NOW);
  assert.equal(harness.getReports(C)[0].resolved_at, null);
  assert.equal(harness.getReports(D)[0].resolved_at, NOW);

  assert.deepEqual(harness.getBlocks(), [
    { kind: "md5", value: md5Part1, reason: "child-safety" },
    { kind: "md5", value: md5Part2, reason: "child-safety" },
    { kind: "user", value: "u1", reason: "child-safety" },
  ]);

  assert.deepEqual(
    [...harness.objects.keys()].sort(),
    [`preserved/${A}`, `preserved/${A}/2`, `shares/${C}`].sort()
  );
  assert.equal(harness.objects.get(`preserved/${A}`)?.contentType, "image/jpeg");
  assert.equal(new TextDecoder().decode(harness.objects.get(`preserved/${A}`)?.bytes), "csam-1");
  assert.equal(new TextDecoder().decode(harness.objects.get(`preserved/${A}/2`)?.bytes), "csam-2");
});

test("remove-csam reports when no image was left to preserve", async () => {
  const harness = setup({
    shares: [{ id: A, user_id: "u1", status: "held", reports: 1 }],
    reports: [{ id: "r1", share_id: A, reason: "child-safety" }],
  });

  const result = await runAdminAction(harness.db, harness.store, A, "remove-csam", NOW);
  assert.deepEqual(result, {
    ok: true,
    message: "Removed and account blocked, but there was no image left to preserve. Say so in your CyberTipline report.",
  });
  assert.equal(harness.getShare(A).status, "removed");
  assert.equal(harness.getShare(A).preserved, 0);
  assert.deepEqual(harness.getBlocks(), [{ kind: "user", value: "u1", reason: "child-safety" }]);
});

test("remove-csam rolls back preserved R2 objects when db.batch fails", async () => {
  const harness = setup({
    shares: [{ id: A, user_id: "u1", status: "held", md5: "11111111111111111111111111111111", reports: 1, parts: 2 }],
    reports: [{ id: "r1", share_id: A, reason: "child-safety" }],
    objects: {
      [`shares/${A}`]: { data: "part-1" },
      [`shares/${A}/2`]: { data: "part-2" },
    },
  });

  harness.setFailNextBatch(new Error("D1 batch failure"));

  await assert.rejects(
    () => runAdminAction(harness.db, harness.store, A, "remove-csam", NOW),
    /D1 batch failure/
  );

  // Preserved copies must be rolled back, while original shares and DB state remain untouched.
  assert.deepEqual([...harness.objects.keys()].sort(), [`shares/${A}`, `shares/${A}/2`]);
  assert.equal(harness.getShare(A).status, "held");
  assert.equal(harness.getShare(A).preserved, 0);
  assert.equal(harness.getReports(A)[0].resolved_at, null);
  assert.deepEqual(harness.getBlocks(), []);
});

test("block-user removes eligible user shares, skips shares under child-safety hold, and deletes only removed images", async () => {
  const harness = setup({
    shares: [
      { id: A, user_id: "u1", status: "live", reports: 1, parts: 2 },
      { id: B, user_id: "u1", status: "held", reports: 1, parts: 1 },
      { id: C, user_id: "u1", status: "deleted", reports: 0, parts: 1 },
      { id: D, user_id: "u2", status: "live", reports: 0, parts: 1 },
    ],
    reports: [
      { id: "r1", share_id: A, reason: "spam" },
      { id: "r2", share_id: B, reason: "child-safety" },
    ],
    objects: {
      [`shares/${A}`]: { data: "a1" },
      [`shares/${A}/2`]: { data: "a2" },
      [`shares/${B}`]: { data: "b1" },
      [`shares/${D}`]: { data: "d1" },
    },
  });

  const result = await runAdminAction(harness.db, harness.store, A, "block-user", NOW);
  assert.deepEqual(result, { ok: true, message: "Account blocked; 1 link(s) taken down." });

  assert.equal(harness.getShare(A).status, "removed");
  assert.equal(harness.getShare(A).removed_reason, "account blocked");
  assert.equal(harness.getShare(B).status, "held");
  assert.equal(harness.getShare(C).status, "deleted");
  assert.equal(harness.getShare(D).status, "live");

  assert.equal(harness.getReports(A)[0].resolved_at, NOW);
  assert.equal(harness.getReports(B)[0].resolved_at, null);

  assert.deepEqual(harness.getBlocks(), [{ kind: "user", value: "u1", reason: "rules" }]);
  assert.deepEqual([...harness.objects.keys()].sort(), [`shares/${B}`, `shares/${D}`]);
});

test("unblock-user removes only the user block from share_blocks", async () => {
  const harness = setup({
    shares: [{ id: A, user_id: "u1", status: "removed" }],
    blocks: [
      { kind: "user", value: "u1", reason: "rules" },
      { kind: "md5", value: "11111111111111111111111111111111", reason: "rules" },
    ],
  });

  const result = await runAdminAction(harness.db, harness.store, A, "unblock-user", NOW);
  assert.deepEqual(result, { ok: true, message: "Account can make links again." });
  assert.deepEqual(harness.getBlocks(), [
    { kind: "md5", value: "11111111111111111111111111111111", reason: "rules" },
  ]);
});

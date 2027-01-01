import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";
import { DatabaseSync } from "node:sqlite";

import { UP_STATUSES } from "../src/server/sharesCore.ts";

const migrationsDir = new URL("../migrations/", import.meta.url);
const ALL_MIGRATIONS = readdirSync(migrationsDir)
  .filter((name) => name.endsWith(".sql"))
  .sort()
  .map((name) => readFileSync(new URL(name, migrationsDir), "utf8"))
  .join("\n");

const openDb = () => {
  const db = new DatabaseSync(":memory:");
  db.exec(ALL_MIGRATIONS);
  return db;
};

const explain = (db: DatabaseSync, sql: string, ...params: unknown[]) => {
  const rows = db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...(params as never[])) as { detail: string }[];
  return rows.map((row) => row.detail).join("\n");
};

test("all 8 D1 queries use targeted indexes without full table scans or temp B-tree sorts", () => {
  const db = openDb();
  const now = Date.UTC(2026, 11, 1, 4, 17);

  // 1. accounts.ts saveChallenge cleanup
  const challengePlan = explain(db, "DELETE FROM auth_challenges WHERE expires_at < ?", now);
  assert.doesNotMatch(challengePlan, /\bSCAN auth_challenges\b/);
  assert.match(challengePlan, /auth_challenges_expiry/);

  // 2. admin/shares.astro owner_up correlated subquery
  const ownerUpPlan = explain(
    db,
    `SELECT COUNT(*) FROM shares WHERE user_id = ? AND status IN ${UP_STATUSES}`,
    "u1"
  );
  assert.doesNotMatch(ownerUpPlan, /\bSCAN shares\b/);
  assert.match(ownerUpPlan, /shares_user_status/);

  // 3. admin/shares.astro owner_removed correlated subquery
  const ownerRemovedPlan = explain(
    db,
    "SELECT COUNT(*) FROM shares WHERE user_id = ? AND status = 'removed'",
    "u1"
  );
  assert.doesNotMatch(ownerRemovedPlan, /\bSCAN shares\b/);
  assert.match(ownerRemovedPlan, /shares_user_status/);

  // 4. admin/shares.astro recent removals sorted by removed_at DESC
  const removalsPlan = explain(
    db,
    "SELECT id FROM shares WHERE status = 'removed' ORDER BY removed_at DESC LIMIT 20"
  );
  assert.doesNotMatch(removalsPlan, /\bSCAN shares\b/);
  assert.doesNotMatch(removalsPlan, /USE TEMP B-TREE FOR ORDER BY/);
  assert.match(removalsPlan, /shares_status_removed/);

  // 5. admin/shares.astro split stored-byte sum
  const storedPlan = explain(
    db,
    `SELECT
       (SELECT COALESCE(SUM(bytes), 0) FROM shares WHERE status IN ${UP_STATUSES})
         + (SELECT COALESCE(SUM(bytes), 0) FROM shares WHERE preserved = 1 AND status NOT IN ${UP_STATUSES}) AS stored`
  );
  assert.doesNotMatch(storedPlan, /\bSCAN shares(?! USING\b)/);
  assert.match(storedPlan, /shares_preserved/);

  // 6. sharesCore.ts USER_QUOTA_SQL / INSERT_SHARE_SQL up count
  const quotaUpPlan = explain(
    db,
    `SELECT COUNT(*) FROM shares WHERE user_id = ? AND status IN ${UP_STATUSES} AND expires_at > ?`,
    "u1",
    now
  );
  assert.doesNotMatch(quotaUpPlan, /\bSCAN shares\b/);
  assert.match(quotaUpPlan, /shares_user_status/);

  // 7. shareCleanup.ts abandoned pending/uploading lookup
  const abandonedPlan = explain(
    db,
    "SELECT id FROM shares WHERE status IN ('pending', 'uploading') AND created_at <= ? LIMIT ?",
    now,
    50
  );
  assert.doesNotMatch(abandonedPlan, /\bSCAN shares\b/);
  assert.match(abandonedPlan, /shares_status_created/);

  // 8. shareCleanup.ts unpreserved removed purge lookup
  const removedPurgePlan = explain(
    db,
    "SELECT id FROM shares WHERE status = 'removed' AND preserved = 0 AND removed_at <= ? LIMIT ?",
    now,
    1000
  );
  assert.doesNotMatch(removedPurgePlan, /\bSCAN shares\b/);
  assert.match(removedPurgePlan, /shares_status_removed/);
});

test("split admin stored-byte sum matches the original OR query across all share states", () => {
  const db = openDb();
  const now = Date.UTC(2026, 11, 1, 4, 17);
  const insert = db.prepare(
    `INSERT INTO shares (id, user_id, created_at, expires_at, status, platform, source_url, title, alt_text, bytes, preserved)
     VALUES (?, 'u1', ?, ?, ?, 'x', 'https://x.com/a/status/1', 't', 'alt', ?, ?)`
  );

  insert.run("aaaaaaaa", now, now + 1000, "live", 1000, 0);
  insert.run("bbbbbbbb", now, now + 1000, "held", 2000, 0);
  insert.run("cccccccc", now, now + 1000, "pending", null, 0);
  insert.run("dddddddd", now, now + 1000, "removed", 3000, 1);
  insert.run("eeeeeeee", now, now + 1000, "removed", 4000, 0);
  insert.run("ffffffff", now, now + 1000, "expired", 5000, 0);
  // Edge case: active status with preserved = 1 must not be double-counted.
  insert.run("gggggggg", now, now + 1000, "held", 6000, 1);

  const original = db
    .prepare(`SELECT COALESCE(SUM(bytes), 0) AS stored FROM shares WHERE status IN ${UP_STATUSES} OR preserved = 1`)
    .get() as { stored: number };

  const split = db
    .prepare(
      `SELECT
         (SELECT COALESCE(SUM(bytes), 0) FROM shares WHERE status IN ${UP_STATUSES})
           + (SELECT COALESCE(SUM(bytes), 0) FROM shares WHERE preserved = 1 AND status NOT IN ${UP_STATUSES}) AS stored`
    )
    .get() as { stored: number };

  assert.equal(original.stored, 1000 + 2000 + 3000 + 6000);
  assert.equal(split.stored, original.stored);
});

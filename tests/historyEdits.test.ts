import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";

import {
  countEditSql,
  HISTORY_DAILY_EDITS,
  HISTORY_PINS_MAX,
  TAGS_MAX,
  withinEditsSql,
} from "../src/server/historyCore.ts";

const MIGRATIONS = new URL("../migrations/", import.meta.url);

const database = () => {
  const db = new DatabaseSync(":memory:");
  db.exec("PRAGMA foreign_keys = ON");
  for (const file of readdirSync(MIGRATIONS).filter((name) => name.endsWith(".sql")).sort()) {
    db.exec(readFileSync(new URL(file, MIGRATIONS), "utf8"));
  }
  return db;
};

const addUser = (db: DatabaseSync, id: string) =>
  db.prepare("INSERT INTO users (id, created_at) VALUES (?, 0)").run(id);

const addExport = (db: DatabaseSync, userId: string, id: string, createdAt: number) =>
  db
    .prepare(
      `INSERT INTO exports (id, user_id, created_at, platform, source_url, post_key, title, kind)
       VALUES (?, ?, ?, 'x', ?, ?, ?, 'png')`
    )
    .run(id, userId, createdAt, `https://x.com/user/status/${createdAt}`, `x:${createdAt}`, `Post ${id}`);

// Mirrors the pin/unpin/tag batch SQL in src/pages/api/me/exports/[id].ts:L68-L126.
const owned = "EXISTS (SELECT 1 FROM exports WHERE id = ? AND user_id = ?)";

const pinExport = (db: DatabaseSync, userId: string, exportId: string, day: number, now: number) => {
  const edit = db.prepare(countEditSql).get(day, userId) as { history_edits: number };
  const result = db
    .prepare(
      `UPDATE exports SET pinned_at = COALESCE(pinned_at, ?)
       WHERE id = ? AND user_id = ? AND ${withinEditsSql}
         AND (pinned_at IS NOT NULL OR (SELECT COUNT(*) FROM exports WHERE user_id = ? AND pinned_at IS NOT NULL) < ?)`
    )
    .run(now, exportId, userId, userId, userId, HISTORY_PINS_MAX);
  return { edits: edit.history_edits, changes: Number(result.changes) };
};

const unpinExport = (db: DatabaseSync, userId: string, exportId: string, day: number) => {
  const edit = db.prepare(countEditSql).get(day, userId) as { history_edits: number };
  const result = db
    .prepare(
      `UPDATE exports SET pinned_at = NULL
       WHERE id = ? AND user_id = ? AND ${withinEditsSql}`
    )
    .run(exportId, userId, userId);
  return { edits: edit.history_edits, changes: Number(result.changes) };
};

const setTags = (db: DatabaseSync, userId: string, exportId: string, tags: string[], day: number, now: number) => {
  const existing = db
    .prepare("SELECT name FROM tags WHERE user_id = ?")
    .all(userId) as { name: string }[];
  const known = new Set(existing.map((tag) => tag.name.toLowerCase()));
  const added = tags.filter((name) => !known.has(name.toLowerCase()));

  const edit = db.prepare(countEditSql).get(day, userId) as { history_edits: number };
  for (const name of added) {
    db.prepare(
      `INSERT OR IGNORE INTO tags (id, user_id, name, created_at)
       SELECT ?, ?, ?, ? WHERE ${withinEditsSql}
         AND (SELECT COUNT(*) FROM tags WHERE user_id = ?) < ?`
    ).run(`tag:${userId}:${name}:${now}`, userId, name, now, userId, userId, TAGS_MAX);
  }
  db.prepare(
    `DELETE FROM export_tags WHERE export_id = ? AND ${owned} AND ${withinEditsSql}
       AND tag_id NOT IN (SELECT id FROM tags WHERE user_id = ? AND name IN (SELECT value FROM json_each(?)))`
  ).run(exportId, exportId, userId, userId, userId, JSON.stringify(tags));
  db.prepare(
    `INSERT OR IGNORE INTO export_tags (export_id, tag_id)
     SELECT ?, id FROM tags WHERE user_id = ? AND name IN (SELECT value FROM json_each(?))
       AND ${owned} AND ${withinEditsSql}`
  ).run(exportId, userId, JSON.stringify(tags), exportId, userId, userId);
  db.prepare(
    "DELETE FROM tags WHERE user_id = ? AND NOT EXISTS (SELECT 1 FROM export_tags WHERE tag_id = tags.id)"
  ).run(userId);
  return { edits: edit.history_edits };
};

const exportTags = (db: DatabaseSync, exportId: string) =>
  (
    db
      .prepare(
        "SELECT tags.name FROM export_tags JOIN tags ON tags.id = export_tags.tag_id WHERE export_tags.export_id = ? ORDER BY tags.name"
      )
      .all(exportId) as { name: string }[]
  ).map((row) => row.name);

const allUserTags = (db: DatabaseSync, userId: string) =>
  (db.prepare("SELECT name FROM tags WHERE user_id = ? ORDER BY name").all(userId) as { name: string }[]).map(
    (row) => row.name
  );

test("countEditSql increments up to HISTORY_DAILY_EDITS + 1, caps there, and resets on a new UTC day", () => {
  const db = database();
  addUser(db, "u1");
  const within = () =>
    (db.prepare(`SELECT ${withinEditsSql} AS ok`).get("u1") as { ok: number }).ok === 1;

  for (let i = 1; i <= HISTORY_DAILY_EDITS; i++) {
    const row = db.prepare(countEditSql).get(100, "u1") as { history_edits: number };
    assert.equal(row.history_edits, i);
    assert.equal(within(), true);
  }

  // One past the cap refuses edits and stops growing.
  const over1 = db.prepare(countEditSql).get(100, "u1") as { history_edits: number };
  assert.equal(over1.history_edits, HISTORY_DAILY_EDITS + 1);
  assert.equal(within(), false);

  const over2 = db.prepare(countEditSql).get(100, "u1") as { history_edits: number };
  assert.equal(over2.history_edits, HISTORY_DAILY_EDITS + 1);
  assert.equal(within(), false);

  // Next UTC day resets to 1.
  const nextDay = db.prepare(countEditSql).get(101, "u1") as { history_edits: number };
  assert.equal(nextDay.history_edits, 1);
  assert.equal(within(), true);
});

test("pin cap enforces HISTORY_PINS_MAX, preserves existing pinned_at, and respects daily edit cap", () => {
  const db = database();
  addUser(db, "u1");
  for (let i = 1; i <= HISTORY_PINS_MAX + 1; i++) {
    addExport(db, "u1", `e${i}`, i);
  }

  for (let i = 1; i <= HISTORY_PINS_MAX; i++) {
    const { changes } = pinExport(db, "u1", `e${i}`, 1, 1000 + i);
    assert.equal(changes, 1);
  }

  // 51st unpinned export cannot be pinned.
  const blocked = pinExport(db, "u1", `e${HISTORY_PINS_MAX + 1}`, 1, 2000);
  assert.equal(blocked.changes, 0);
  const unpinnedRow = db
    .prepare("SELECT pinned_at FROM exports WHERE id = ?")
    .get(`e${HISTORY_PINS_MAX + 1}`) as { pinned_at: number | null };
  assert.equal(unpinnedRow.pinned_at, null);

  // Re-pinning an already-pinned export succeeds and preserves original pinned_at.
  const repin = pinExport(db, "u1", "e1", 1, 9999);
  assert.equal(repin.changes, 1);
  const pinnedRow = db.prepare("SELECT pinned_at FROM exports WHERE id = 'e1'").get() as { pinned_at: number | null };
  assert.equal(pinnedRow.pinned_at, 1001);

  // Unpinning one frees a slot for the 51st export.
  assert.equal(unpinExport(db, "u1", "e1", 1).changes, 1);
  assert.equal(pinExport(db, "u1", `e${HISTORY_PINS_MAX + 1}`, 1, 3000).changes, 1);

  // Reaching the daily edit cap blocks both pin and unpin mutations.
  db.prepare("UPDATE users SET history_edits_day = 1, history_edits = ? WHERE id = 'u1'").run(HISTORY_DAILY_EDITS);
  const cappedUnpin = unpinExport(db, "u1", "e2", 1);
  assert.equal(cappedUnpin.edits, HISTORY_DAILY_EDITS + 1);
  assert.equal(cappedUnpin.changes, 0);
  const stillPinned = db.prepare("SELECT pinned_at FROM exports WHERE id = 'e2'").get() as { pinned_at: number | null };
  assert.equal(stillPinned.pinned_at, 1002);
});

test("tag cap enforces TAGS_MAX, cleans up orphan tags, and respects daily edit cap", () => {
  const db = database();
  addUser(db, "u1");
  for (let i = 1; i <= 10; i++) {
    addExport(db, "u1", `e${i}`, i);
  }

  // Create TAGS_MAX (30) distinct tags across 6 exports (5 tags each).
  for (let i = 0; i < 6; i++) {
    const batch = Array.from({ length: 5 }, (_, j) => `t${i * 5 + j + 1}`);
    setTags(db, "u1", `e${i + 1}`, batch, 1, 100 + i);
  }
  assert.equal(allUserTags(db, "u1").length, TAGS_MAX);

  // Trying to create a 31st tag is blocked by the SQL cap.
  setTags(db, "u1", "e7", ["overflow"], 1, 200);
  assert.deepEqual(exportTags(db, "e7"), []);
  assert.equal(allUserTags(db, "u1").length, TAGS_MAX);

  // Reusing an existing tag (case-insensitively) still works at the cap.
  setTags(db, "u1", "e7", ["T1"], 1, 201);
  assert.deepEqual(exportTags(db, "e7"), ["t1"]);

  // Removing a shared tag (t1) from e1 keeps it because e7 still uses it,
  // while removing exclusive tags (t2..t5) deletes those orphan tags.
  setTags(db, "u1", "e1", [], 1, 202);
  assert.deepEqual(exportTags(db, "e1"), []);
  assert.deepEqual(exportTags(db, "e7"), ["t1"]);
  assert.equal(allUserTags(db, "u1").length, TAGS_MAX - 4);
  assert.equal(allUserTags(db, "u1").includes("t1"), true);
  assert.equal(allUserTags(db, "u1").includes("t2"), false);

  // Freed slots allow adding new tags again.
  setTags(db, "u1", "e8", ["fresh"], 1, 203);
  assert.deepEqual(exportTags(db, "e8"), ["fresh"]);

  // Reaching the daily edit cap leaves existing tags untouched.
  db.prepare("UPDATE users SET history_edits_day = 1, history_edits = ? WHERE id = 'u1'").run(HISTORY_DAILY_EDITS);
  const capped = setTags(db, "u1", "e8", [], 1, 204);
  assert.equal(capped.edits, HISTORY_DAILY_EDITS + 1);
  assert.deepEqual(exportTags(db, "e8"), ["fresh"]);
});

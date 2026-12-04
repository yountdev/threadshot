import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";

import {
  COUNT_SAVE_SQL,
  EXPORT_COLUMNS,
  type ExportRow,
  historyListQuery,
  parseKinds,
  postKey,
  RECORD_EXPORT_SQL,
  searchTerms,
  toExport,
} from "../src/server/historyCore.ts";

const MIGRATIONS = new URL("../migrations/", import.meta.url);

// Every migration, with `before` run ahead of the one-per-post migration.
const database = (before?: (db: DatabaseSync) => void) => {
  const db = new DatabaseSync(":memory:");
  db.exec("PRAGMA foreign_keys = ON");
  for (const file of readdirSync(MIGRATIONS).filter((name) => name.endsWith(".sql")).sort()) {
    if (file.startsWith("0008") && before) {
      before(db);
    }
    db.exec(readFileSync(new URL(file, MIGRATIONS), "utf8"));
  }
  return db;
};

const addUser = (db: DatabaseSync, id: string) =>
  db.prepare("INSERT INTO users (id, created_at, history_enabled) VALUES (?, 0, 1)").run(id);

const record = (db: DatabaseSync, id: string, at: number, url: string, kind: string, cap = 100) => {
  db.prepare(COUNT_SAVE_SQL).run(7, "u1", cap);
  return db
    .prepare(RECORD_EXPORT_SQL)
    .get(id, "u1", at, "x", url, postKey("x", url), "Marko: thumb ad", kind, null, 7, cap) as
    | { id: string; has_thumbnail: number }
    | undefined;
};

const entries = (db: DatabaseSync, userId = "u1") =>
  (
    db.prepare(`SELECT ${EXPORT_COLUMNS} FROM exports WHERE user_id = ? ORDER BY created_at DESC`).all(userId) as unknown as ExportRow[]
  ).map(toExport);

test("X posts are keyed by status id, other posts by link", () => {
  assert.equal(postKey("x", "https://x.com/Marko/status/123"), "x:123");
  assert.equal(postKey("x", "https://x.com/i/status/123"), "x:123");
  assert.equal(postKey("hn", "https://news.ycombinator.com/item?id=9"), "https://news.ycombinator.com/item?id=9");
});

test("formats come back in a fixed order without repeats", () => {
  assert.deepEqual(parseKinds("mp4,png,mp4", "mp4"), ["png", "mp4"]);
  assert.deepEqual(parseKinds(null, "gif"), ["gif"]);
});

test("a repeat export of a post folds into its entry and moves it to the top", () => {
  const db = database();
  addUser(db, "u1");
  assert.equal(record(db, "a", 1, "https://x.com/Marko/status/1", "mp4")?.id, "a");
  record(db, "b", 2, "https://x.com/other/status/2", "png");
  db.prepare("UPDATE exports SET has_thumbnail = 1, pinned_at = 5 WHERE id = 'a'").run();
  const again = record(db, "c", 3, "https://x.com/marko/status/1", "png");
  assert.deepEqual({ ...again }, { id: "a", has_thumbnail: 1 });
  record(db, "d", 4, "https://x.com/Marko/status/1", "png");
  const [top, next] = entries(db);
  assert.equal(entries(db).length, 2);
  assert.deepEqual([top.id, top.createdAt, top.kind, top.kinds, top.pinnedAt, top.hasThumbnail], [
    "a",
    4,
    "png",
    ["png", "mp4"],
    5,
    true,
  ]);
  assert.equal(next.id, "b");
  const found = historyListQuery({ userId: "u1", tag: null, terms: searchTerms("marko") }, { pinned: true });
  assert.deepEqual((db.prepare(found.sql).all(...found.binds) as { id: string }[]).map((row) => row.id), ["a"]);
});

test("history off records nothing", () => {
  const db = database();
  db.prepare("INSERT INTO users (id, created_at, history_enabled) VALUES ('u1', 0, 0)").run();
  assert.equal(record(db, "a", 1, "https://x.com/m/status/1", "png"), undefined);
});

test("repeat exports of one post count toward the daily cap", () => {
  const db = database();
  addUser(db, "u1");
  assert.ok(record(db, "a", 1, "https://x.com/m/status/1", "png", 2));
  assert.ok(record(db, "b", 2, "https://x.com/m/status/1", "gif", 2));
  assert.equal(record(db, "c", 3, "https://x.com/m/status/1", "mp4", 2), undefined);
  assert.deepEqual(entries(db)[0].kinds, ["png", "gif"]);
});

test("the migration merges existing repeats, keeping tags, pins, links and thumbnails", () => {
  const db = database((db) => {
    db.prepare("INSERT INTO users (id, created_at) VALUES ('u1', 0), ('u2', 0)").run();
    const add = db.prepare(
      "INSERT INTO exports (id, user_id, created_at, platform, source_url, title, kind, has_thumbnail, pinned_at) VALUES (?, ?, ?, 'x', ?, 'Marko', ?, ?, ?)"
    );
    add.run("old", "u1", 10, "https://x.com/Marko/status/1", "png", 1, null);
    add.run("mid", "u1", 20, "https://x.com/marko/status/1", "gif", 0, 15);
    add.run("new", "u1", 30, "https://x.com/Marko/status/1", "mp4", 0, null);
    add.run("solo", "u1", 25, "https://x.com/a/status/2", "png", 0, null);
    add.run("theirs", "u2", 40, "https://x.com/Marko/status/1", "png", 0, null);
    db.prepare("INSERT INTO tags (id, user_id, name, created_at) VALUES ('t1', 'u1', 'ads', 0)").run();
    db.prepare("INSERT INTO export_tags (export_id, tag_id) VALUES ('new', 't1')").run();
    db.prepare(
      `INSERT INTO shares (id, user_id, export_id, created_at, expires_at, status, platform, source_url, title, alt_text)
       VALUES ('s1', 'u1', 'mid', 0, 99, 'live', 'x', 'https://x.com/Marko/status/1', 'Marko', '')`
    ).run();
  });
  const mine = entries(db);
  assert.deepEqual(mine.map((entry) => entry.id), ["old", "solo"]);
  const [merged] = mine;
  assert.deepEqual(
    [merged.createdAt, merged.kind, merged.kinds, merged.pinnedAt, merged.hasThumbnail, merged.tags, merged.share?.id],
    [30, "mp4", ["png", "gif", "mp4"], 15, true, ["ads"], "s1"]
  );
  assert.deepEqual(entries(db, "u2").map((entry) => entry.id), ["theirs"]);
  const search = db.prepare("SELECT COUNT(*) AS n FROM exports_search").get() as { n: number };
  assert.equal(search.n, 3);
  assert.throws(() =>
    db
      .prepare("INSERT INTO exports (id, user_id, created_at, platform, source_url, post_key, title, kind) VALUES ('dup', 'u1', 1, 'x', 'x', 'x:1', 't', 'png')")
      .run()
  );
});

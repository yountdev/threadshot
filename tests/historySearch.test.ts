import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";

import {
  historyListQuery,
  ownerHex,
  searchTerms,
  TRIM_EXPORTS_SQL,
} from "../src/server/historyCore.ts";

const MIGRATIONS = new URL("../migrations/", import.meta.url);

// A database with every migration applied, optionally holding rows made
// before the search migration so its backfill runs on them.
const database = (before?: (db: DatabaseSync) => void) => {
  const db = new DatabaseSync(":memory:");
  db.exec("PRAGMA foreign_keys = ON");
  for (const file of readdirSync(MIGRATIONS).filter((name) => name.endsWith(".sql")).sort()) {
    if (file.startsWith("0006") && before) {
      before(db);
    }
    db.exec(readFileSync(new URL(file, MIGRATIONS), "utf8"));
  }
  return db;
};

const addUser = (db: DatabaseSync, id: string) =>
  db.prepare("INSERT INTO users (id, created_at) VALUES (?, 0)").run(id);

let clock = 0;
const addExport = (db: DatabaseSync, userId: string, id: string, sourceUrl: string, title: string) => {
  const platform = sourceUrl.includes("x.com") ? "x" : sourceUrl.includes("reddit") ? "reddit" : "hn";
  db.prepare(
    "INSERT INTO exports (id, user_id, created_at, platform, source_url, title, kind) VALUES (?, ?, ?, ?, ?, ?, 'png')"
  ).run(id, userId, ++clock, platform, sourceUrl, title);
};

const list = (db: DatabaseSync, userId: string, query: string, options: { tag?: string; pinned?: boolean } = {}) => {
  const filter = { userId, tag: options.tag ?? null, terms: searchTerms(query) };
  const { sql, binds } = historyListQuery(
    filter,
    options.pinned ? { pinned: true } : { pinned: false, cursor: null, limit: 31 }
  );
  return (db.prepare(sql).all(...binds) as { id: string }[]).map((row) => row.id);
};

const search = (db: DatabaseSync, userId: string, query: string) => list(db, userId, query);

const seed = (db: DatabaseSync) => {
  addUser(db, "Ab-c_1");
  addUser(db, "ab-C_1");
  addExport(db, "Ab-c_1", "x1", "https://x.com/jack/status/20", "jack: just setting up my twttr");
  addExport(db, "Ab-c_1", "r1", "https://www.reddit.com/r/woodworking/comments/abc/", "Finished my first dovetail box");
  addExport(db, "Ab-c_1", "h1", "https://news.ycombinator.com/item?id=8863", "Show HN: Café dovetail calculator");
  addExport(db, "ab-C_1", "x2", "https://x.com/jack/status/21", "jack: another account's post");
};

test("search terms drop punctuation, @ and r/, and repeat words", () => {
  assert.deepEqual(searchTerms("  @Jack r/Pics pics \"quote\" OR* "), ["jack", "pics", "quote", "or"]);
  assert.deepEqual(searchTerms("café"), ["café"]);
  assert.deepEqual(searchTerms("—"), []);
  assert.deepEqual(searchTerms(null), []);
  assert.equal(searchTerms("a b c d e f g h i j k").length, 8);
});

test("the owner token is the same hex SQLite's hex() gives", () => {
  const db = new DatabaseSync(":memory:");
  const row = db.prepare("SELECT hex(?) AS hex").get("Ab-c_1é") as { hex: string };
  assert.equal(ownerHex("Ab-c_1é"), row.hex);
});

test("history search matches titles, handles, subreddits and sites within one account", () => {
  const db = database();
  seed(db);
  assert.deepEqual(search(db, "Ab-c_1", "@jack"), ["x1"]);
  assert.deepEqual(search(db, "Ab-c_1", "r/woodworking"), ["r1"]);
  assert.deepEqual(search(db, "Ab-c_1", "dove"), ["h1", "r1"]);
  assert.deepEqual(search(db, "Ab-c_1", "dovetail hacker"), ["h1"]);
  assert.deepEqual(search(db, "Ab-c_1", "cafe"), ["h1"]);
  assert.deepEqual(search(db, "Ab-c_1", "twitter"), ["x1"]);
  assert.deepEqual(search(db, "ab-C_1", "jack"), ["x2"]);
  assert.deepEqual(search(db, "ab-C_1", "dovetail"), []);
});

test("deletes, trims, clear all and account deletes leave nothing in the index", () => {
  const db = database();
  seed(db);
  const indexed = () => (db.prepare("SELECT COUNT(*) AS n FROM exports_search").get() as { n: number }).n;
  assert.equal(indexed(), 4);
  db.prepare("DELETE FROM exports WHERE id = ?").run("h1");
  assert.deepEqual(search(db, "Ab-c_1", "dovetail"), ["r1"]);
  db.prepare("DELETE FROM exports WHERE user_id = ?").run("ab-C_1");
  assert.equal(indexed(), 2);
  db.prepare("DELETE FROM users WHERE id = ?").run("Ab-c_1");
  assert.equal(indexed(), 0);
});

test("the migration indexes entries made before it", () => {
  const db = database(seed);
  assert.deepEqual(search(db, "Ab-c_1", "woodworking"), ["r1"]);
  assert.deepEqual(search(db, "ab-C_1", "jack"), ["x2"]);
  addExport(db, "Ab-c_1", "x3", "https://x.com/someone/status/22", "someone: new post");
  assert.deepEqual(search(db, "Ab-c_1", "someone"), ["x3"]);
});

const tag = (db: DatabaseSync, userId: string, exportId: string, name: string) => {
  db.prepare("INSERT OR IGNORE INTO tags (id, user_id, name, created_at) VALUES (?, ?, ?, 0)").run(
    `${userId}:${name}`,
    userId,
    name
  );
  const tagId = (db.prepare("SELECT id FROM tags WHERE user_id = ? AND name = ?").get(userId, name) as { id: string }).id;
  db.prepare("INSERT INTO export_tags (export_id, tag_id) VALUES (?, ?)").run(exportId, tagId);
};

test("search, tag and pins narrow the list together", () => {
  const db = database();
  seed(db);
  addExport(db, "Ab-c_1", "r2", "https://www.reddit.com/r/woodworking/comments/def/", "A dovetail jig");
  tag(db, "Ab-c_1", "r1", "Shop");
  tag(db, "Ab-c_1", "h1", "shop");
  db.prepare("UPDATE exports SET pinned_at = 1 WHERE id = ?").run("r1");

  assert.deepEqual(list(db, "Ab-c_1", "dovetail"), ["r2", "h1"]);
  assert.deepEqual(list(db, "Ab-c_1", "dovetail", { pinned: true }), ["r1"]);
  assert.deepEqual(list(db, "Ab-c_1", "dovetail", { tag: "SHOP" }), ["h1"]);
  assert.deepEqual(list(db, "Ab-c_1", "dovetail", { tag: "shop", pinned: true }), ["r1"]);
  assert.deepEqual(list(db, "Ab-c_1", "woodworking", { tag: "shop" }), []);
  assert.deepEqual(list(db, "Ab-c_1", "", { tag: "shop" }), ["h1"]);
  assert.deepEqual(list(db, "Ab-c_1", ""), ["r2", "h1", "x1"]);
  assert.deepEqual(list(db, "ab-C_1", "", { tag: "shop" }), []);
});

test("the trim keeps pinned entries and takes the rest out of the index", () => {
  const db = database();
  seed(db);
  db.prepare("UPDATE exports SET pinned_at = 1 WHERE id = ?").run("x1");
  const trimmed = (db.prepare(TRIM_EXPORTS_SQL).all("Ab-c_1", 1) as { id: string }[]).map((row) => row.id);
  assert.deepEqual(trimmed, ["r1"]);
  assert.deepEqual(list(db, "Ab-c_1", "jack", { pinned: true }), ["x1"]);
  assert.deepEqual(list(db, "Ab-c_1", "dovetail"), ["h1"]);
  const indexed = db.prepare("SELECT COUNT(*) AS n FROM exports_search").get() as { n: number };
  assert.equal(indexed.n, 3);
});

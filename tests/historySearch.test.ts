import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";

import {
  cursorFor,
  historyListQuery,
  ownerHex,
  parseCursor,
  searchTerms,
  TRIM_EXPORTS_SQL,
} from "../src/server/historyCore.ts";

const MIGRATIONS = new URL("../migrations/", import.meta.url);

// A database with every migration applied, optionally running a hook right
// before a named migration prefix (defaults to 0006) to test backfills.
const database = (before?: (db: DatabaseSync) => void, beforePrefix = "0006") => {
  const db = new DatabaseSync(":memory:");
  db.exec("PRAGMA foreign_keys = ON");
  for (const file of readdirSync(MIGRATIONS).filter((name) => name.endsWith(".sql")).sort()) {
    if (file.startsWith(beforePrefix) && before) {
      before(db);
    }
    db.exec(readFileSync(new URL(file, MIGRATIONS), "utf8"));
  }
  return db;
};

const addUser = (db: DatabaseSync, id: string) =>
  db.prepare("INSERT INTO users (id, created_at) VALUES (?, 0)").run(id);

let clock = 0;
const addExport = (
  db: DatabaseSync,
  userId: string,
  id: string,
  sourceUrl: string,
  title: string,
  platformOverride?: string,
  createdAt?: number
) => {
  const platform =
    platformOverride ??
    (sourceUrl.includes("x.com")
      ? "x"
      : sourceUrl.includes("reddit")
        ? "reddit"
        : sourceUrl.includes("bsky.app")
          ? "bsky"
          : sourceUrl.includes("/@")
            ? "mastodon"
            : "hn");
  db.prepare(
    "INSERT INTO exports (id, user_id, created_at, platform, source_url, title, kind) VALUES (?, ?, ?, ?, ?, ?, 'png')"
  ).run(id, userId, createdAt ?? ++clock, platform, sourceUrl, title);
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

test("history search indexes Bluesky handles/DIDs and Mastodon hosts/handles on insert", () => {
  const db = database();
  addUser(db, "u1");
  addUser(db, "u2");

  addExport(db, "u1", "b1", "https://bsky.app/profile/jay.bsky.team/post/3abc", "Protocol update");
  addExport(db, "u1", "b2", "https://bsky.app/profile/did:plc:z72i7hdynmk6r22z27h6tvur/post/3def", "DID post");
  addExport(db, "u1", "m1", "https://mastodon.social/@Gargron/109350615091192634", "Release notes");
  addExport(db, "u1", "m2", "https://hachyderm.io/@alice/statuses/01HABC", "Rust tips");
  addExport(db, "u1", "m3", "https://fosstodon.org/@bob@infosec.exchange/123456", "Security post");
  addExport(db, "u2", "b3", "https://bsky.app/profile/jay.bsky.team/post/3ghi", "Other account");

  // Bluesky handle, domain, DID, and platform synonyms
  assert.deepEqual(search(db, "u1", "@jay.bsky.team"), ["b1"]);
  assert.deepEqual(search(db, "u1", "jay"), ["b1"]);
  assert.deepEqual(search(db, "u1", "bluesky"), ["b2", "b1"]);
  assert.deepEqual(search(db, "u1", "bsky"), ["b2", "b1"]);
  assert.deepEqual(search(db, "u1", "z72i7hdynmk6r22z27h6tvur"), ["b2"]);

  // Mastodon handle, host, /statuses/ URL, and federated remote handle
  assert.deepEqual(search(db, "u1", "@gargron"), ["m1"]);
  assert.deepEqual(search(db, "u1", "mastodon.social"), ["m1"]);
  assert.deepEqual(search(db, "u1", "gargron@mastodon.social"), ["m1"]);
  assert.deepEqual(search(db, "u1", "hachyderm"), ["m2"]);
  assert.deepEqual(search(db, "u1", "@alice hachyderm.io"), ["m2"]);
  assert.deepEqual(search(db, "u1", "infosec.exchange"), ["m3"]);
  assert.deepEqual(search(db, "u1", "@bob fosstodon"), ["m3"]);
  assert.deepEqual(search(db, "u1", "mastodon"), ["m3", "m2", "m1"]);

  // Account isolation
  assert.deepEqual(search(db, "u2", "jay.bsky.team"), ["b3"]);
  assert.deepEqual(search(db, "u2", "hachyderm"), []);
});

test("migration 0016 backfills existing Bluesky and Mastodon rows without duplicating index entries", () => {
  const db = database((beforeDb) => {
    addUser(beforeDb, "u1");
    addExport(beforeDb, "u1", "x1", "https://x.com/jack/status/20", "First tweet");
    addExport(beforeDb, "u1", "b1", "https://bsky.app/profile/alice.bsky.social/post/3xyz", "Hello sky");
    addExport(beforeDb, "u1", "m1", "https://hachyderm.io/@kris/999", "Hello fediverse");

    // Before migration 0016 runs, 0006 only indexed the bare platform name.
    assert.deepEqual(search(beforeDb, "u1", "alice.bsky.social"), []);
    assert.deepEqual(search(beforeDb, "u1", "hachyderm.io"), []);
    assert.deepEqual(search(beforeDb, "u1", "@kris"), []);
  }, "0016");

  // After migration 0016 runs, pre-existing Bluesky and Mastodon rows are searchable by handle/host.
  assert.deepEqual(search(db, "u1", "@alice.bsky.social"), ["b1"]);
  assert.deepEqual(search(db, "u1", "bluesky"), ["b1"]);
  assert.deepEqual(search(db, "u1", "hachyderm.io"), ["m1"]);
  assert.deepEqual(search(db, "u1", "@kris"), ["m1"]);
  assert.deepEqual(search(db, "u1", "@jack"), ["x1"]);

  // No duplicate FTS5 rows were created during backfill.
  const counts = db.prepare("SELECT COUNT(*) AS n FROM exports_search").get() as { n: number };
  assert.equal(counts.n, 3);
});

test("all D1 migrations apply cleanly and create expected tables and triggers", () => {
  const db = database();
  const tables = new Set(
    (db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as { name: string }[]).map((row) => row.name)
  );
  for (const name of [
    "users",
    "passkeys",
    "sessions",
    "recovery_codes",
    "auth_challenges",
    "user_settings",
    "exports",
    "exports_search",
    "styles",
    "tags",
    "export_tags",
    "shares",
    "share_reports",
    "share_blocks",
    "shortcut_keys",
  ]) {
    assert.ok(tables.has(name), `expected table ${name} after running all migrations`);
  }
  const triggers = new Set(
    (db.prepare("SELECT name FROM sqlite_master WHERE type = 'trigger'").all() as { name: string }[]).map((row) => row.name)
  );
  assert.ok(triggers.has("exports_search_insert"));
  assert.ok(triggers.has("exports_search_delete"));
});

test("historyListQuery paginates deterministically with cursors across created_at ties", () => {
  const db = database();
  addUser(db, "u1");
  addExport(db, "u1", "e1", "https://bsky.app/profile/a.bsky.social/post/1", "Entry 1", "bsky", 100);
  addExport(db, "u1", "e2", "https://bsky.app/profile/b.bsky.social/post/2", "Entry 2", "bsky", 200);
  addExport(db, "u1", "e3", "https://bsky.app/profile/c.bsky.social/post/3", "Entry 3", "bsky", 200);
  addExport(db, "u1", "e4", "https://bsky.app/profile/d.bsky.social/post/4", "Entry 4", "bsky", 300);

  const page1Query = historyListQuery(
    { userId: "u1", tag: null, terms: searchTerms("bluesky") },
    { pinned: false, cursor: null, limit: 2 }
  );
  const page1 = db.prepare(page1Query.sql).all(...page1Query.binds) as { id: string; created_at: number }[];
  assert.deepEqual(
    page1.map((row) => row.id),
    ["e4", "e3"]
  );

  const nextCursor = parseCursor(cursorFor(page1[1]));
  assert.deepEqual(nextCursor, { createdAt: 200, id: "e3" });

  const page2Query = historyListQuery(
    { userId: "u1", tag: null, terms: searchTerms("bluesky") },
    { pinned: false, cursor: nextCursor, limit: 2 }
  );
  const page2 = db.prepare(page2Query.sql).all(...page2Query.binds) as { id: string; created_at: number }[];
  assert.deepEqual(
    page2.map((row) => row.id),
    ["e2", "e1"]
  );
});

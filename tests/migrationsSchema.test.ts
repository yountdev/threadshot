import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";

const MIGRATIONS = new URL("../migrations/", import.meta.url);

const migrationFiles = () =>
  readdirSync(MIGRATIONS)
    .filter((name) => name.endsWith(".sql"))
    .sort();

const applyAllMigrations = (hooks?: Record<string, (db: DatabaseSync) => void>) => {
  const db = new DatabaseSync(":memory:");
  db.exec("PRAGMA foreign_keys = ON");
  for (const file of migrationFiles()) {
    const prefix = file.slice(0, 4);
    hooks?.[prefix]?.(db);
    db.exec(readFileSync(new URL(file, MIGRATIONS), "utf8"));
  }
  return db;
};

const addUser = (db: DatabaseSync, id: string) =>
  db.prepare("INSERT INTO users (id, created_at) VALUES (?, 1000)").run(id);

test("all migrations apply cleanly with unique monotonic prefixes on an empty database with foreign keys enabled", () => {
  const files = migrationFiles();
  assert.equal(files[0], "0001_accounts.sql");
  const prefixes = files.map((file) => Number.parseInt(file.slice(0, 4), 10));
  for (let i = 0; i < prefixes.length; i++) {
    assert.equal(prefixes[i], i + 1, `expected contiguous prefix ${String(i + 1).padStart(4, "0")} for ${files[i]}`);
  }
  const db = applyAllMigrations();
  const fk = db.prepare("PRAGMA foreign_keys").get() as { foreign_keys: number };
  assert.equal(fk.foreign_keys, 1);
  const check = db.prepare("PRAGMA foreign_key_check").all();
  assert.deepEqual(check, []);
});

test("all migrations apply cleanly with pre-existing five-platform rows", () => {
  const db = applyAllMigrations({
    "0006": (db) => {
      addUser(db, "u1");
      const insert = db.prepare(
        "INSERT INTO exports (id, user_id, created_at, platform, source_url, title, kind) VALUES (?, 'u1', ?, ?, ?, ?, 'png')"
      );
      insert.run("e-x", 1, "x", "https://x.com/jack/status/20", "X post");
      insert.run("e-r", 2, "reddit", "https://www.reddit.com/r/rust/comments/abc/", "Reddit post");
      insert.run("e-h", 3, "hn", "https://news.ycombinator.com/item?id=8863", "HN post");
      insert.run("e-b", 4, "bsky", "https://bsky.app/profile/alice.bsky.social/post/3k2a", "Bluesky post");
      insert.run("e-m", 5, "mastodon", "https://mastodon.social/@bob/112233", "Mastodon post");
    },
  });
  const count = db.prepare("SELECT COUNT(*) AS n FROM exports").get() as { n: number };
  const indexed = db.prepare("SELECT COUNT(*) AS n FROM exports_search").get() as { n: number };
  assert.equal(count.n, 5);
  assert.equal(indexed.n, 5);
  assert.deepEqual(db.prepare("PRAGMA foreign_key_check").all(), []);
});

test("0001_accounts foreign keys reject orphans and cascade user deletes while preserving shares", () => {
  const db = applyAllMigrations();
  assert.throws(() =>
    db
      .prepare("INSERT INTO passkeys (id, user_id, public_key, name, created_at) VALUES ('pk1', 'missing', 'key', 'Mac', 1)")
      .run()
  );
  assert.throws(() =>
    db
      .prepare("INSERT INTO sessions (id, user_id, created_at, expires_at) VALUES ('s1', 'missing', 1, 2)")
      .run()
  );
  assert.throws(() =>
    db.prepare("INSERT INTO recovery_codes (code_hash, user_id) VALUES ('rc1', 'missing')").run()
  );
  assert.throws(() =>
    db
      .prepare("INSERT INTO user_settings (user_id, settings, version, updated_at) VALUES ('missing', '{}', 1, 1)")
      .run()
  );

  addUser(db, "u1");
  db.prepare("INSERT INTO passkeys (id, user_id, public_key, name, created_at) VALUES ('pk1', 'u1', 'key', 'Mac', 1)").run();
  db.prepare("INSERT INTO sessions (id, user_id, created_at, expires_at) VALUES ('s1', 'u1', 1, 999)").run();
  db.prepare("INSERT INTO recovery_codes (code_hash, user_id) VALUES ('rc1', 'u1')").run();
  db.prepare("INSERT INTO user_settings (user_id, settings, version, updated_at) VALUES ('u1', '{}', 1, 1)").run();
  db.prepare(
    "INSERT INTO styles (id, user_id, name, settings, created_at, updated_at) VALUES ('st1', 'u1', 'Warm', '{}', 1, 1)"
  ).run();
  db.prepare(
    "INSERT INTO exports (id, user_id, created_at, platform, source_url, post_key, title, kind) VALUES ('e1', 'u1', 1, 'bsky', 'https://bsky.app/profile/alice.bsky.social/post/1', 'https://bsky.app/profile/alice.bsky.social/post/1', 'hello', 'png')"
  ).run();
  db.prepare("INSERT INTO tags (id, user_id, name, created_at) VALUES ('t1', 'u1', 'fav', 1)").run();
  db.prepare("INSERT INTO export_tags (export_id, tag_id) VALUES ('e1', 't1')").run();
  db.prepare("INSERT INTO shortcut_keys (key_hash, user_id, created_at) VALUES ('kh1', 'u1', 1)").run();
  db.prepare(
    `INSERT INTO shares (id, user_id, export_id, created_at, expires_at, status, platform, source_url, title, alt_text)
     VALUES ('sh1', 'u1', 'e1', 1, 999, 'removed', 'bsky', 'https://bsky.app/profile/alice.bsky.social/post/1', 'hello', '')`
  ).run();

  db.prepare("DELETE FROM users WHERE id = 'u1'").run();

  const count = (table: string) =>
    (db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;

  assert.equal(count("passkeys"), 0);
  assert.equal(count("sessions"), 0);
  assert.equal(count("recovery_codes"), 0);
  assert.equal(count("user_settings"), 0);
  assert.equal(count("styles"), 0);
  assert.equal(count("exports"), 0);
  assert.equal(count("tags"), 0);
  assert.equal(count("export_tags"), 0);
  assert.equal(count("exports_search"), 0);
  assert.equal(count("shortcut_keys"), 0);
  // Shares intentionally outlive deleted accounts for moderation/removal records.
  assert.equal(count("shares"), 1);
});

test("0004_saved_styles enforces case-insensitive unique style names per user", () => {
  const db = applyAllMigrations();
  addUser(db, "u1");
  addUser(db, "u2");

  const insert = db.prepare(
    "INSERT INTO styles (id, user_id, name, settings, created_at, updated_at) VALUES (?, ?, ?, '{}', 1, 1)"
  );
  insert.run("s1", "u1", "Paper");
  // Same user, different case must fail.
  assert.throws(() => insert.run("s2", "u1", "paper"));
  assert.throws(() => insert.run("s3", "u1", "PAPER"));
  // Different user, same name must succeed.
  insert.run("s4", "u2", "paper");

  const defaults = db
    .prepare("SELECT style_writes_day, style_writes FROM users WHERE id = 'u1'")
    .get() as { style_writes_day: number; style_writes: number };
  assert.deepEqual({ ...defaults }, { style_writes_day: 0, style_writes: 0 });
});

test("migrations 0009 through 0012 add expected columns, defaults, and shortcut_keys constraints", () => {
  const db = applyAllMigrations();
  addUser(db, "u1");
  addUser(db, "u2");

  // 0009 & 0011 defaults on users
  const user = db
    .prepare("SELECT photo_upload_url, photo_upload_key, photo_upload_enabled FROM users WHERE id = 'u1'")
    .get() as { photo_upload_url: string | null; photo_upload_key: string | null; photo_upload_enabled: number };
  assert.deepEqual(
    { ...user },
    { photo_upload_url: null, photo_upload_key: null, photo_upload_enabled: 0 }
  );
  db.prepare(
    "UPDATE users SET photo_upload_url = 'https://photos.example/upload', photo_upload_key = 'secret', photo_upload_enabled = 1 WHERE id = 'u1'"
  ).run();
  const updatedUser = db
    .prepare("SELECT photo_upload_url, photo_upload_key, photo_upload_enabled FROM users WHERE id = 'u1'")
    .get() as { photo_upload_url: string | null; photo_upload_key: string | null; photo_upload_enabled: number };
  assert.deepEqual(
    { ...updatedUser },
    { photo_upload_url: "https://photos.example/upload", photo_upload_key: "secret", photo_upload_enabled: 1 }
  );

  // 0010 shortcut_keys: one key per user, unique key_hash, FK to users
  assert.throws(() =>
    db.prepare("INSERT INTO shortcut_keys (key_hash, user_id, created_at) VALUES ('h0', 'missing', 1)").run()
  );
  db.prepare("INSERT INTO shortcut_keys (key_hash, user_id, created_at) VALUES ('h1', 'u1', 1)").run();
  assert.throws(() =>
    db.prepare("INSERT INTO shortcut_keys (key_hash, user_id, created_at) VALUES ('h2', 'u1', 2)").run()
  );
  assert.throws(() =>
    db.prepare("INSERT INTO shortcut_keys (key_hash, user_id, created_at) VALUES ('h1', 'u2', 2)").run()
  );
  db.prepare("INSERT INTO shortcut_keys (key_hash, user_id, created_at) VALUES ('h2', 'u2', 2)").run();
  db.prepare("DELETE FROM users WHERE id = 'u2'").run();
  const remainingKeys = db.prepare("SELECT key_hash FROM shortcut_keys").all() as { key_hash: string }[];
  assert.deepEqual(
    remainingKeys.map((row) => row.key_hash),
    ["h1"]
  );

  // 0012 share parts default and share_reports cascade/uniqueness
  db.prepare(
    `INSERT INTO shares (id, user_id, created_at, expires_at, platform, source_url, title, alt_text)
     VALUES ('sh1', 'u1', 1, 999, 'x', 'https://x.com/a/status/1', 'title', 'alt')`
  ).run();
  const share = db.prepare("SELECT parts FROM shares WHERE id = 'sh1'").get() as { parts: number };
  assert.equal(share.parts, 1);

  db.prepare(
    "INSERT INTO share_reports (id, share_id, created_at, reason, reporter) VALUES ('r1', 'sh1', 1, 'spam', 'rep1')"
  ).run();
  assert.throws(() =>
    db
      .prepare(
        "INSERT INTO share_reports (id, share_id, created_at, reason, reporter) VALUES ('r2', 'sh1', 2, 'spam', 'rep1')"
      )
      .run()
  );
  db.prepare("DELETE FROM shares WHERE id = 'sh1'").run();
  const reports = db.prepare("SELECT COUNT(*) AS n FROM share_reports").get() as { n: number };
  assert.equal(reports.n, 0);
});

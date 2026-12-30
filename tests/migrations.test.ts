import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";

const MIGRATIONS_DIR = new URL("../migrations/", import.meta.url);

const migrationFiles = () =>
  readdirSync(MIGRATIONS_DIR)
    .filter((name) => name.endsWith(".sql"))
    .sort();

const applyFiles = (db: DatabaseSync, files: string[]) => {
  for (const file of files) {
    db.exec(readFileSync(new URL(file, MIGRATIONS_DIR), "utf8"));
  }
};

test("migration files have unique numeric prefixes and match #53 numbering for share_site_stats and daily_quotas", () => {
  const files = migrationFiles();
  const prefixes = files.map((file) => {
    const match = /^(\d{4})_/.exec(file);
    assert.ok(match, `expected 4-digit migration prefix on ${file}`);
    return match[1];
  });

  assert.equal(
    new Set(prefixes).size,
    prefixes.length,
    `duplicate migration prefixes found: ${files.join(", ")}`
  );
  assert.ok(
    !files.includes("0013_share_site_stats.sql"),
    "share_site_stats must not allocate 0013"
  );
  assert.ok(
    !files.includes("0014_daily_quotas.sql"),
    "daily_quotas must not allocate 0014"
  );
  assert.ok(files.includes("0014_share_site_stats.sql"));
  assert.ok(files.includes("0015_daily_quotas.sql"));
});

test("migration sequence applies cleanly from an empty database", () => {
  const db = new DatabaseSync(":memory:");
  db.exec("PRAGMA foreign_keys = ON");
  applyFiles(db, migrationFiles());

  const stats = db
    .prepare("SELECT id, site_today, stored_bytes FROM share_site_stats WHERE id = 1")
    .get() as { id: number; site_today: number; stored_bytes: number } | undefined;
  assert.deepEqual({ ...stats }, { id: 1, site_today: 0, stored_bytes: 0 });

  const dailyQuotasIndex = db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND name = 'daily_quotas_day'")
    .get() as { name: string } | undefined;
  assert.equal(dailyQuotasIndex?.name, "daily_quotas_day");
});

test("migration sequence upgrades cleanly from the main schema (0001-0012) and backfills share_site_stats", () => {
  const files = migrationFiles();
  const mainFiles = files.filter((file) => file <= "0012_share_parts.sql");
  const newFiles = files.filter((file) => file > "0012_share_parts.sql");

  assert.equal(mainFiles.length, 12);
  assert.deepEqual(newFiles, ["0014_share_site_stats.sql", "0015_daily_quotas.sql"]);

  const db = new DatabaseSync(":memory:");
  db.exec("PRAGMA foreign_keys = ON");
  applyFiles(db, mainFiles);

  const now = Date.now();
  const yesterday = now - 2 * 86_400_000;
  db.prepare("INSERT INTO users (id, created_at) VALUES (?, ?)").run("u1", yesterday);

  const insertShare = db.prepare(
    `INSERT INTO shares (id, user_id, created_at, expires_at, status, platform, source_url, title, alt_text, bytes, parts, preserved)
     VALUES (?, ?, ?, ?, ?, 'reddit', 'https://www.reddit.com/r/test/comments/1/', 'Title', 'Alt', ?, ?, ?)`
  );

  // Live share created today with known byte size.
  insertShare.run("s-live-today", "u1", now, now + 86_400_000, "live", 12_345, 1, 0);

  // Pending 2-part share created yesterday (null bytes -> 5 MiB * parts reservation).
  insertShare.run("s-pending-old", "u1", yesterday, now + 86_400_000, "pending", null, 2, 0);

  // Removed preserved share created yesterday (counts toward stored_bytes).
  insertShare.run("s-preserved", "u1", yesterday, now + 86_400_000, "removed", 6_789, 1, 1);

  // Deleted share (excluded from stored_bytes).
  insertShare.run("s-deleted", "u1", yesterday, now + 86_400_000, "deleted", 99_999, 1, 0);

  applyFiles(db, newFiles);

  const stats = db
    .prepare("SELECT id, site_today, stored_bytes FROM share_site_stats WHERE id = 1")
    .get() as { id: number; site_today: number; stored_bytes: number } | undefined;
  assert.deepEqual(
    { ...stats },
    {
      id: 1,
      site_today: 1,
      stored_bytes: 12_345 + 5_242_880 * 2 + 6_789,
    }
  );

  db.prepare(
    "INSERT INTO daily_quotas (prefix, day, bucket_type, bucket_id, count) VALUES ('exp', '2026-12-30', 'site', 'all', 1)"
  ).run();
  const quotaRow = db
    .prepare("SELECT count FROM daily_quotas WHERE prefix = 'exp' AND day = '2026-12-30'")
    .get() as { count: number } | undefined;
  assert.equal(quotaRow?.count, 1);
});

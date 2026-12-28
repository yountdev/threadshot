import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";

import {
  deleteSharesSql,
  ERASE_SHARES_SQL,
  INSERT_SHARE_SQL,
  SHARE_DAILY_CAP,
  SHARE_LIVE_MAX,
  SHARE_MAX_BYTES,
  SHARE_TTL_MS,
  SITE_STATS_SQL,
  USER_QUOTA_SQL,
} from "../src/server/sharesCore.ts";

const MIGRATIONS = new URL("../migrations/", import.meta.url);
const DAY_START = Date.UTC(2026, 11, 1, 0, 0, 0);
const NOW = DAY_START + 6 * 60 * 60 * 1000;

const database = () => {
  const db = new DatabaseSync(":memory:");
  db.exec("PRAGMA foreign_keys = ON");
  for (const file of readdirSync(MIGRATIONS).filter((name) => name.endsWith(".sql")).sort()) {
    db.exec(readFileSync(new URL(file, MIGRATIONS), "utf8"));
  }
  return db;
};

interface ShareSeed {
  id: string;
  user_id?: string;
  export_id?: string | null;
  created_at?: number;
  expires_at?: number;
  status?: string;
  bytes?: number | null;
  reports?: number;
  preserved?: number;
  parts?: number;
}

const seedShare = (db: DatabaseSync, seed: ShareSeed) =>
  db
    .prepare(
      `INSERT INTO shares (id, user_id, export_id, created_at, expires_at, status, platform, source_url, title, alt_text, bytes, reports, preserved, parts)
       VALUES (?, ?, ?, ?, ?, ?, 'x', 'https://x.com/a/status/1', 't', 'alt', ?, ?, ?, ?)`
    )
    .run(
      seed.id,
      seed.user_id ?? "u1",
      seed.export_id ?? null,
      seed.created_at ?? NOW - 1000,
      seed.expires_at ?? NOW + SHARE_TTL_MS,
      seed.status ?? "live",
      seed.bytes ?? null,
      seed.reports ?? 0,
      seed.preserved ?? 0,
      seed.parts ?? 1
    );

const seedReport = (db: DatabaseSync, id: string, shareId: string, reason: string, resolvedAt: number | null = null) =>
  db
    .prepare(
      `INSERT INTO share_reports (id, share_id, created_at, reason, reporter, resolved_at)
       VALUES (?, ?, ?, ?, ?, ?)`
    )
    .run(id, shareId, NOW - 500, reason, `rep-${id}`, resolvedAt);

const addUser = (db: DatabaseSync, id: string) =>
  db.prepare("INSERT INTO users (id, created_at, history_enabled) VALUES (?, 0, 1)").run(id);

const addExport = (db: DatabaseSync, id: string, userId: string) =>
  db
    .prepare(
      `INSERT INTO exports (id, user_id, created_at, platform, source_url, title, kind)
       VALUES (?, ?, ?, 'x', 'https://x.com/a/status/1', 't', 'png')`
    )
    .run(id, userId, NOW - 2000);

test("USER_QUOTA_SQL counts daily shares, unexpired up shares, and user blocks", () => {
  const db = database();
  seedShare(db, { id: "s_live01", created_at: DAY_START, status: "live" });
  seedShare(db, { id: "s_pend01", created_at: DAY_START + 10, status: "pending" });
  seedShare(db, { id: "s_del001", created_at: DAY_START + 20, status: "deleted" });
  seedShare(db, { id: "s_old_up", created_at: DAY_START - 1, status: "held" });
  seedShare(db, { id: "s_exp001", created_at: DAY_START - 100, expires_at: NOW, status: "live" });
  seedShare(db, { id: "s_rem001", created_at: DAY_START - 100, status: "removed" });
  seedShare(db, { id: "s_other1", user_id: "u2", created_at: DAY_START + 5, status: "live" });

  // md5 blocks and blocks for other users do not block u1.
  db.prepare("INSERT INTO share_blocks (kind, value, created_at) VALUES ('md5', 'u1', ?), ('user', 'u2', ?)").run(NOW, NOW);

  const unblocked = db.prepare(USER_QUOTA_SQL).get("u1", DAY_START, NOW) as {
    today: number;
    up: number;
    blocked: number;
  };
  assert.deepEqual({ ...unblocked }, { today: 3, up: 3, blocked: 0 });

  db.prepare("INSERT INTO share_blocks (kind, value, created_at) VALUES ('user', 'u1', ?)").run(NOW);
  const blocked = db.prepare(USER_QUOTA_SQL).get("u1", DAY_START, NOW) as {
    today: number;
    up: number;
    blocked: number;
  };
  assert.equal(blocked.blocked, 1);
});

test("SITE_STATS_SQL sums multi-part pending budgets, uploaded bytes, and preserved removed bytes", () => {
  const db = database();
  // Uploaded live share uses actual bytes.
  seedShare(db, { id: "s_live01", user_id: "u1", created_at: DAY_START, status: "live", bytes: 120_000, parts: 3 });
  // Pending multi-part share with NULL bytes reserves SHARE_MAX_BYTES * parts.
  seedShare(db, { id: "s_pend01", user_id: "u2", created_at: DAY_START + 5, status: "pending", bytes: null, parts: 4 });
  // Uploading single-part share with NULL bytes reserves SHARE_MAX_BYTES.
  seedShare(db, { id: "s_upld01", user_id: "u2", created_at: DAY_START - 1, status: "uploading", bytes: null, parts: 1 });
  // Preserved removed share counts its bytes.
  seedShare(db, { id: "s_pres01", user_id: "u1", created_at: DAY_START - 10, status: "removed", bytes: 45_000, preserved: 1 });
  // Non-preserved removed, deleted, and expired shares are excluded from stored.
  seedShare(db, { id: "s_rem001", user_id: "u1", created_at: DAY_START - 20, status: "removed", bytes: 99_000, preserved: 0 });
  seedShare(db, { id: "s_del001", user_id: "u1", created_at: DAY_START + 10, status: "deleted", bytes: 88_000 });
  seedShare(db, { id: "s_exp001", user_id: "u1", created_at: DAY_START - 30, status: "expired", bytes: 77_000 });

  const stats = db.prepare(SITE_STATS_SQL).get(DAY_START) as { site_today: number; stored: number };
  assert.deepEqual(
    { ...stats },
    {
      site_today: 3,
      stored: 120_000 + SHARE_MAX_BYTES * 4 + SHARE_MAX_BYTES + 45_000,
    }
  );
});

test("INSERT_SHARE_SQL checks export_id ownership and enforces daily, live, and block caps", () => {
  const db = database();
  addUser(db, "u1");
  addUser(db, "u2");
  addExport(db, "exp-u1", "u1");
  addExport(db, "exp-u2", "u2");

  const insertShare = (id: string, userId: string, exportId: string | null, parts = 1) =>
    db
      .prepare(INSERT_SHARE_SQL)
      .run(id, userId, exportId, NOW, NOW + SHARE_TTL_MS, "x", "https://x.com/a/status/1", "t", "alt", DAY_START, parts);

  // Own export_id is linked; another user's export_id resolves to NULL.
  assert.equal(insertShare("s_own001", "u1", "exp-u1", 5).changes, 1);
  assert.equal(insertShare("s_other1", "u1", "exp-u2", 2).changes, 1);
  assert.equal(insertShare("s_miss01", "u1", "no-such-export", 1).changes, 1);

  const rows = db.prepare("SELECT id, export_id, status, parts FROM shares ORDER BY id").all() as {
    id: string;
    export_id: string | null;
    status: string;
    parts: number;
  }[];
  assert.deepEqual(
    rows.map((r) => ({ ...r })),
    [
      { id: "s_miss01", export_id: null, status: "pending", parts: 1 },
      { id: "s_other1", export_id: null, status: "pending", parts: 2 },
      { id: "s_own001", export_id: "exp-u1", status: "pending", parts: 5 },
    ]
  );

  // Daily cap enforcement: u1 already has 3 shares today; fill up to SHARE_DAILY_CAP.
  for (let i = 3; i < SHARE_DAILY_CAP; i++) {
    assert.equal(insertShare(`s_day00${i}`, "u1", null).changes, 1);
  }
  assert.equal(insertShare("s_daycap", "u1", null).changes, 0);

  // Live cap enforcement: seed SHARE_LIVE_MAX unexpired shares for u2 from yesterday.
  for (let i = 0; i < SHARE_LIVE_MAX; i++) {
    seedShare(db, { id: `u2_${String(i).padStart(5, "0")}`, user_id: "u2", created_at: DAY_START - 1000, status: "live" });
  }
  assert.equal(insertShare("s_livcap", "u2", null).changes, 0);

  // User block enforcement: u3 is blocked despite zero shares.
  addUser(db, "u3");
  db.prepare("INSERT INTO share_blocks (kind, value, created_at) VALUES ('user', 'u3', ?)").run(NOW);
  assert.equal(insertShare("s_block1", "u3", null).changes, 0);
});

test("deleteSharesSql marks eligible up shares deleted, keeps child-safety holds, and returns (id, parts)", () => {
  const db = database();
  seedShare(db, { id: "s_live01", user_id: "u1", status: "live", parts: 3 });
  seedShare(db, { id: "s_held01", user_id: "u1", status: "held", parts: 2 });
  seedShare(db, { id: "s_csopen", user_id: "u1", status: "held", parts: 4 });
  seedShare(db, { id: "s_csresl", user_id: "u1", status: "live", parts: 5 });
  seedShare(db, { id: "s_spam01", user_id: "u1", status: "live", parts: 2 });
  seedShare(db, { id: "s_rem001", user_id: "u1", status: "removed", parts: 1 });
  seedShare(db, { id: "s_exp001", user_id: "u1", status: "expired", parts: 1 });
  seedShare(db, { id: "s_other1", user_id: "u2", status: "live", parts: 6 });

  seedReport(db, "r1", "s_csopen", "child-safety", null);
  seedReport(db, "r2", "s_csresl", "child-safety", NOW - 100);
  seedReport(db, "r3", "s_spam01", "spam", null);

  const deleted = db.prepare(deleteSharesSql("user_id = ?")).all("u1") as { id: string; parts: number }[];
  assert.deepEqual(
    deleted.map((r) => ({ ...r })).sort((a, b) => a.id.localeCompare(b.id)),
    [
      { id: "s_csresl", parts: 5 },
      { id: "s_held01", parts: 2 },
      { id: "s_live01", parts: 3 },
      { id: "s_spam01", parts: 2 },
    ]
  );

  const statuses = Object.fromEntries(
    (db.prepare("SELECT id, status FROM shares").all() as { id: string; status: string }[]).map((r) => [r.id, r.status])
  );
  assert.equal(statuses.s_csopen, "held");
  assert.equal(statuses.s_rem001, "removed");
  assert.equal(statuses.s_exp001, "expired");
  assert.equal(statuses.s_other1, "live");
  assert.equal(statuses.s_live01, "deleted");
  assert.equal(statuses.s_csresl, "deleted");
  assert.equal(statuses.s_spam01, "deleted");
});

test("ERASE_SHARES_SQL deletes eligible shares, cascades resolved reports, and keeps holds, open reports, and removals", () => {
  const db = database();
  seedShare(db, { id: "s_plain1", user_id: "u1", status: "live", parts: 2, reports: 0 });
  seedShare(db, { id: "s_resrep", user_id: "u1", status: "deleted", parts: 3, reports: 0 });
  seedShare(db, { id: "s_openrp", user_id: "u1", status: "live", parts: 4, reports: 1 });
  seedShare(db, { id: "s_csopen", user_id: "u1", status: "held", parts: 5, reports: 0 });
  seedShare(db, { id: "s_rem001", user_id: "u1", status: "removed", parts: 1, reports: 0 });
  seedShare(db, { id: "s_other1", user_id: "u2", status: "live", parts: 2, reports: 0 });

  seedReport(db, "r_res", "s_resrep", "spam", NOW - 100);
  seedReport(db, "r_open", "s_openrp", "spam", null);
  seedReport(db, "r_cs", "s_csopen", "child-safety", null);

  const erased = db.prepare(ERASE_SHARES_SQL).all("u1") as { id: string; parts: number }[];
  assert.deepEqual(
    erased.map((r) => ({ ...r })).sort((a, b) => a.id.localeCompare(b.id)),
    [
      { id: "s_plain1", parts: 2 },
      { id: "s_resrep", parts: 3 },
    ]
  );

  const remainingShares = (db.prepare("SELECT id FROM shares ORDER BY id").all() as { id: string }[]).map((r) => r.id);
  assert.deepEqual(remainingShares, ["s_csopen", "s_openrp", "s_other1", "s_rem001"]);

  // Resolved report on s_resrep was cascaded via PRAGMA foreign_keys = ON; others stay.
  const remainingReports = (db.prepare("SELECT id FROM share_reports ORDER BY id").all() as { id: string }[]).map(
    (r) => r.id
  );
  assert.deepEqual(remainingReports, ["r_cs", "r_open"]);
});

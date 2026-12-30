import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";

import {
  ACCOUNT_DAILY_LIMIT,
  ANIMATED_QUOTA,
  checkQuota,
  EXPRESS_QUOTA,
  pruneExportQuotas,
  type QuotaDb,
  SITE_DAILY_LIMIT,
  visitorHash,
} from "../src/server/exportQuota.ts";

const MIGRATION = readFileSync(new URL("../migrations/0013_export_quotas.sql", import.meta.url), "utf8");

interface QuotaRow {
  prefix: string;
  day: string;
  scope: string;
  subject: string;
  count: number;
}

const setupDb = () => {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec(MIGRATION);
  const db: QuotaDb = {
    prepare: (sql: string) => ({
      bind: (...values: unknown[]) => ({
        async all<T>() {
          return { results: sqlite.prepare(sql).all(...(values as never[])) as T[] };
        },
      }),
    }),
  };
  const rows = () =>
    sqlite
      .prepare("SELECT prefix, day, scope, subject, count FROM export_quotas ORDER BY prefix, day, scope, subject")
      .all() as unknown as QuotaRow[];
  const seed = (prefix: string, day: string, scope: string, subject: string, count: number) => {
    sqlite
      .prepare("INSERT INTO export_quotas (prefix, day, scope, subject, count) VALUES (?, ?, ?, ?, ?)")
      .run(prefix, day, scope, subject, count);
  };
  return { db, sqlite, rows, seed };
};

const now = new Date("2026-11-30T23:00:00Z");

test("an account gets their daily exports, then waits until midnight UTC", async () => {
  const { db } = setupDb();
  for (let i = 0; i < ACCOUNT_DAILY_LIMIT; i++) {
    assert.deepEqual(await checkQuota(db, "a", { spend: true, now }), { available: true });
  }
  assert.deepEqual(await checkQuota(db, "a", { spend: true, now }), {
    available: false,
    reason: "account",
    retryAfter: 3600,
  });
  assert.deepEqual(await checkQuota(db, "b", { now }), { available: true });
});

test("checking without spending counts nothing", async () => {
  const { db, rows } = setupDb();
  assert.deepEqual(await checkQuota(db, "a", { now }), { available: true });
  assert.equal(rows().length, 0);
});

test("the site cap turns the feature off for everyone and resets at midnight UTC", async () => {
  const { db, seed } = setupDb();
  seed("animated", "2026-11-30", "site", "", SITE_DAILY_LIMIT);
  assert.deepEqual(await checkQuota(db, "new", { now }), {
    available: false,
    reason: "site",
    retryAfter: 3600,
  });
  assert.deepEqual(await checkQuota(db, "new", { spend: true, now }), {
    available: false,
    reason: "site",
    retryAfter: 3600,
  });
  const tomorrow = new Date("2026-12-01T00:00:01Z");
  assert.deepEqual(await checkQuota(db, "new", { now: tomorrow }), { available: true });
  assert.deepEqual(await checkQuota(db, "new", { spend: true, now: tomorrow }), { available: true });
});

test("atomic spend succeeds at exact limit boundary and writes nothing on refusal", async () => {
  const { db, rows, seed } = setupDb();
  seed("animated", "2026-11-30", "site", "", SITE_DAILY_LIMIT - 1);

  assert.deepEqual(await checkQuota(db, "u1", { spend: true, now, visitor: "198.51.100.1" }), {
    available: true,
  });
  const afterLast = rows();
  assert.equal(afterLast.find((r) => r.scope === "site")?.count, SITE_DAILY_LIMIT);
  assert.equal(afterLast.find((r) => r.scope === "account")?.count, 1);
  assert.equal(afterLast.find((r) => r.scope === "visitor")?.count, 1);

  // Refused spend must not increment site, account, or visitor counters.
  assert.deepEqual(await checkQuota(db, "u2", { spend: true, now, visitor: "198.51.100.2" }), {
    available: false,
    reason: "site",
    retryAfter: 3600,
  });
  assert.deepEqual(rows(), afterLast);
});

test("per-IP counts are keyed by a hash, never the raw address, and enforce visitor limit", async () => {
  const { db, rows, seed } = setupDb();
  const ip = "203.0.113.7";
  const hash = await visitorHash(ip);
  assert.match(hash, /^[0-9a-f]{32}$/);

  await checkQuota(db, "a", { spend: true, now, visitor: ip });
  const stored = rows();
  assert.ok(stored.every((row) => !row.subject.includes(ip)));
  assert.ok(stored.some((row) => row.scope === "visitor" && row.subject === hash && row.count === 1));

  // Reaching the visitor limit blocks other accounts from the same IP.
  seed("animated", "2026-11-30", "visitor", await visitorHash("203.0.113.8"), ANIMATED_QUOTA.visitor);
  assert.deepEqual(await checkQuota(db, "fresh-user", { spend: true, now, visitor: "203.0.113.8" }), {
    available: false,
    reason: "account",
    retryAfter: 3600,
  });
});

test("Express Mode counts apart from animated exports", async () => {
  const { db } = setupDb();
  for (let i = 0; i < EXPRESS_QUOTA.account; i++) {
    assert.deepEqual(await checkQuota(db, "a", { spend: true, now, limits: EXPRESS_QUOTA }), {
      available: true,
    });
  }
  assert.equal((await checkQuota(db, "a", { now, limits: EXPRESS_QUOTA })).available, false);
  assert.deepEqual(await checkQuota(db, "a", { now }), { available: true });
});

test("pruneExportQuotas deletes rows older than two UTC days and keeps recent ones", async () => {
  const { db, rows, seed } = setupDb();
  seed("animated", "2026-11-27", "site", "", 10);
  seed("express", "2026-11-28", "account", "u1", 3);
  seed("animated", "2026-11-29", "site", "", 5);
  seed("animated", "2026-11-30", "site", "", 7);
  seed("express", "2026-12-01", "site", "", 1);

  const pruned = await pruneExportQuotas(db, new Date("2026-12-01T04:17:00Z"));
  assert.equal(pruned, 2);
  assert.deepEqual(
    rows().map((r) => r.day),
    ["2026-11-29", "2026-11-30", "2026-12-01"]
  );
});

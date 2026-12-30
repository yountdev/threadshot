import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { DatabaseSync } from "node:sqlite";

import {
  ACCOUNT_DAILY_LIMIT,
  checkQuota,
  EXPRESS_QUOTA,
  pruneDailyQuotas,
  type QuotaDb,
  type QuotaStatement,
  SITE_DAILY_LIMIT,
  visitorHash,
} from "../src/server/exportQuota.ts";

const MIGRATION = readFileSync(new URL("../migrations/0015_daily_quotas.sql", import.meta.url), "utf8");

interface BoundOp {
  sql: string;
  values: unknown[];
}

const createQuotaDb = () => {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec(MIGRATION);

  const makeStmt = (sql: string, values: unknown[] = []): QuotaStatement & { _op: BoundOp } => ({
    _op: { sql, values },
    bind(...next: unknown[]) {
      return makeStmt(sql, next);
    },
    async all<T>() {
      return { results: sqlite.prepare(sql).all(...(values as never[])) as T[] };
    },
  });

  const db: QuotaDb = {
    prepare: (sql: string) => makeStmt(sql),
    async batch(statements: QuotaStatement[]) {
      // Yield once before opening the transaction so parallel Promise.all callers
      // truly interleave before reaching SQLite's serialized transaction boundary.
      await Promise.resolve();
      sqlite.exec("BEGIN");
      try {
        const out = statements.map((stmt) => {
          const { sql, values } = (stmt as QuotaStatement & { _op: BoundOp })._op;
          return { results: sqlite.prepare(sql).all(...(values as never[])) };
        });
        sqlite.exec("COMMIT");
        return out;
      } catch (error) {
        sqlite.exec("ROLLBACK");
        throw error;
      }
    },
  };

  const rows = () =>
    sqlite
      .prepare("SELECT prefix, day, bucket_type, bucket_id, count FROM daily_quotas ORDER BY prefix, day, bucket_type, bucket_id")
      .all() as { prefix: string; day: string; bucket_type: string; bucket_id: string; count: number }[];

  const setCount = (prefix: string, day: string, bucketType: string, bucketId: string, count: number) => {
    sqlite
      .prepare(
        `INSERT INTO daily_quotas (prefix, day, bucket_type, bucket_id, count)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT (prefix, day, bucket_type, bucket_id) DO UPDATE SET count = excluded.count`
      )
      .run(prefix, day, bucketType, bucketId, count);
  };

  return { db, sqlite, rows, setCount };
};

const now = new Date("2026-11-30T23:00:00Z");

test("an account gets their daily exports, then waits until midnight UTC", async () => {
  const { db } = createQuotaDb();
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
  const { db, rows } = createQuotaDb();
  await checkQuota(db, "a", { now });
  assert.equal(rows().length, 0);
});

test("the site cap turns the feature off for everyone", async () => {
  const { db, setCount } = createQuotaDb();
  setCount("animated", "2026-11-30", "site", "", SITE_DAILY_LIMIT);
  assert.deepEqual(await checkQuota(db, "new", { now }), {
    available: false,
    reason: "site",
    retryAfter: 3600,
  });
  const tomorrow = new Date("2026-12-01T00:00:01Z");
  assert.deepEqual(await checkQuota(db, "new", { now: tomorrow }), { available: true });
});

test("per-IP counts are keyed by a hash, never the raw address", async () => {
  const { db, rows } = createQuotaDb();
  await checkQuota(db, "a", { spend: true, now, visitor: "203.0.113.7" });
  const all = rows();
  assert.ok(all.every((row) => !row.bucket_id.includes("203.0.113.7")));
  const hash = await visitorHash("203.0.113.7");
  assert.match(hash, /^[0-9a-f]{32}$/);
  assert.ok(all.some((row) => row.bucket_type === "visitor" && row.bucket_id === hash && row.count === 1));
});

test("Express Mode counts apart from animated exports", async () => {
  const { db } = createQuotaDb();
  for (let i = 0; i < EXPRESS_QUOTA.account; i++) {
    await checkQuota(db, "a", { spend: true, now, limits: EXPRESS_QUOTA });
  }
  assert.equal((await checkQuota(db, "a", { now, limits: EXPRESS_QUOTA })).available, false);
  assert.deepEqual(await checkQuota(db, "a", { now }), { available: true });
});

test("5 parallel spends at site count 49 of 50 grant exactly 1 request and persist count 50", async () => {
  const { db, setCount, rows } = createQuotaDb();
  setCount("express", "2026-11-30", "site", "", EXPRESS_QUOTA.site - 1);

  const results = await Promise.all(
    Array.from({ length: 5 }, (_, i) =>
      checkQuota(db, `user-${i}`, { spend: true, now, visitor: `198.51.100.${i + 1}`, limits: EXPRESS_QUOTA })
    )
  );
  const granted = results.filter((res) => res.available);
  const refused = results.filter((res) => !res.available);
  assert.equal(granted.length, 1);
  assert.equal(refused.length, 4);
  for (const res of refused) {
    assert.deepEqual(res, { available: false, reason: "site", retryAfter: 3600 });
  }
  const siteRow = rows().find((row) => row.bucket_type === "site");
  assert.equal(siteRow?.count, EXPRESS_QUOTA.site);
});

test("failed account or visitor cap check leaves zero partial increment on the site counter", async () => {
  const { db, setCount, rows } = createQuotaDb();
  setCount("express", "2026-11-30", "site", "", 5);
  setCount("express", "2026-11-30", "account", "capped-user", EXPRESS_QUOTA.account);

  const accountRefused = await checkQuota(db, "capped-user", {
    spend: true,
    now,
    visitor: "203.0.113.9",
    limits: EXPRESS_QUOTA,
  });
  assert.deepEqual(accountRefused, { available: false, reason: "account", retryAfter: 3600 });
  assert.equal(rows().find((row) => row.bucket_type === "site")?.count, 5);
  assert.equal(rows().find((row) => row.bucket_type === "visitor"), undefined);

  const ipHash = await visitorHash("203.0.113.10");
  setCount("express", "2026-11-30", "visitor", ipHash, EXPRESS_QUOTA.visitor);
  const visitorRefused = await checkQuota(db, "fresh-user", {
    spend: true,
    now,
    visitor: "203.0.113.10",
    limits: EXPRESS_QUOTA,
  });
  assert.deepEqual(visitorRefused, { available: false, reason: "account", retryAfter: 3600 });
  assert.equal(rows().find((row) => row.bucket_type === "site")?.count, 5);
  assert.equal(rows().find((row) => row.bucket_type === "account" && row.bucket_id === "fresh-user"), undefined);
});

test("missing client IP omits the visitor bucket so unrelated accounts do not block each other", async () => {
  const { db, rows } = createQuotaDb();
  // Exhaust EXPRESS_QUOTA.account for user-a and user-b (total 40 > visitor cap 30) with visitor: null.
  for (let i = 0; i < EXPRESS_QUOTA.account; i++) {
    assert.deepEqual(await checkQuota(db, "user-a", { spend: true, now, visitor: null, limits: EXPRESS_QUOTA }), {
      available: true,
    });
  }
  for (let i = 0; i < EXPRESS_QUOTA.account; i++) {
    assert.deepEqual(await checkQuota(db, "user-b", { spend: true, now, visitor: null, limits: EXPRESS_QUOTA }), {
      available: true,
    });
  }
  assert.equal(rows().some((row) => row.bucket_type === "visitor"), false);
  // A third account with no IP is still allowed (site count is 40 < 50).
  assert.deepEqual(await checkQuota(db, "user-c", { spend: true, now, visitor: undefined, limits: EXPRESS_QUOTA }), {
    available: true,
  });
});

test("pruneDailyQuotas deletes rows older than 2 UTC days and keeps recent rows", async () => {
  const { db, setCount, rows } = createQuotaDb();
  setCount("express", "2026-11-27", "site", "", 10);
  setCount("animated", "2026-11-28", "site", "", 20);
  setCount("express", "2026-11-29", "site", "", 30);
  setCount("express", "2026-11-30", "site", "", 40);
  setCount("express", "2026-12-01", "site", "", 5);

  const pruned = await pruneDailyQuotas(db, new Date("2026-12-01T04:17:00Z"));
  assert.equal(pruned, 2);
  assert.deepEqual(
    rows().map((row) => row.day),
    ["2026-11-29", "2026-11-30", "2026-12-01"]
  );
});

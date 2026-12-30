import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";

import { startOfUtcDay } from "../src/lib/time.ts";
import {
  loadSiteStats,
  reserveShare,
  type ShareReservationDb,
  type SiteStatsCache,
  writeSiteStats,
} from "../src/server/shareSiteStats.ts";
import {
  type ShareEntry,
  SHARE_MAX_BYTES,
  SHARE_SITE_DAILY_CAP,
  SHARE_STORAGE_BUDGET,
  SHARE_TTL_MS,
  SITE_STATS_SQL,
  SITE_STATS_TTL_SECONDS,
} from "../src/server/sharesCore.ts";

const MIGRATION = ["0002_export_history.sql", "0007_share_pages.sql", "0012_share_parts.sql"]
  .map((name) => readFileSync(new URL(`../migrations/${name}`, import.meta.url), "utf8"))
  .join("\n");

const NOW = Date.UTC(2026, 11, 1, 12, 0);
const DAY_START = startOfUtcDay(NOW);

const ENTRY = (parts = 1): ShareEntry => ({
  platform: "x",
  sourceUrl: "https://x.com/a/status/1",
  title: "Test post",
  altText: "Alt text",
  exportId: null,
  parts,
});

const setupDb = (shares: { id: string; created_at: number; status?: string; bytes?: number | null; parts?: number }[]) => {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec(MIGRATION);
  const insert = sqlite.prepare(
    `INSERT INTO shares (id, user_id, created_at, expires_at, status, platform, source_url, title, alt_text, bytes, parts)
     VALUES (?, 'u0', ?, ?, ?, 'x', 'https://x.com/a/status/1', 't', 'alt', ?, ?)`
  );
  for (const share of shares) {
    insert.run(
      share.id,
      share.created_at,
      share.created_at + SHARE_TTL_MS,
      share.status ?? "live",
      share.bytes ?? null,
      share.parts ?? 1
    );
  }
  let queries = 0;
  const db: ShareReservationDb = {
    prepare: (sql: string) => ({
      bind: (...values: unknown[]) => ({
        async first<T>() {
          if (sql === SITE_STATS_SQL) {
            queries++;
          }
          return (sqlite.prepare(sql).get(...(values as never[])) as T | undefined) ?? null;
        },
        async run() {
          const result = sqlite.prepare(sql).run(...(values as never[]));
          return { meta: { changes: Number(result.changes) } };
        },
      }),
    }),
  };
  return { db, sqlite, getQueries: () => queries };
};

const memoryCache = () => {
  const entries = new Map<string, Response>();
  const cache: SiteStatsCache = {
    async match(request: Request) {
      const hit = entries.get(request.url);
      return hit ? hit.clone() : undefined;
    },
    async put(request: Request, response: Response) {
      entries.set(request.url, response.clone());
    },
  };
  return { cache, entries };
};

test("cache miss falls back to SITE_STATS_SQL and writeSiteStats populates the cache", async () => {
  const { db, getQueries } = setupDb([
    { id: "aaaaaaaa", created_at: DAY_START + 1000, status: "live", bytes: 120_000 },
    { id: "bbbbbbbb", created_at: DAY_START + 2000, status: "pending", bytes: null, parts: 2 },
    { id: "cccccccc", created_at: DAY_START - 5000, status: "live", bytes: 80_000 },
  ]);
  const { cache, entries } = memoryCache();

  const first = await loadSiteStats(db, DAY_START, NOW, { cache });
  assert.equal(first.cached, false);
  assert.equal(getQueries(), 1);
  assert.deepEqual(first.stats, {
    site_today: 2,
    stored: 120_000 + SHARE_MAX_BYTES * 2 + 80_000,
    expiresAt: NOW + SITE_STATS_TTL_SECONDS * 1000,
  });

  await writeSiteStats(cache, first.key, first.stats, NOW);
  const storedResponse = entries.get(first.key.url);
  assert.ok(storedResponse);
  assert.equal(storedResponse.headers.get("Cache-Control"), `public, s-maxage=${SITE_STATS_TTL_SECONDS}`);

  const second = await loadSiteStats(db, DAY_START, NOW + 5000, { cache });
  assert.equal(second.cached, true);
  assert.equal(getQueries(), 1);
  assert.deepEqual(second.stats, first.stats);
});

test("expired or corrupt cache entries fall back to SITE_STATS_SQL", async () => {
  const { db, getQueries } = setupDb([{ id: "aaaaaaaa", created_at: DAY_START + 1000, bytes: 50_000 }]);
  const { cache, entries } = memoryCache();

  const probe = await loadSiteStats(db, DAY_START, NOW, { cache });
  assert.equal(getQueries(), 1);

  // Write expired payload
  await writeSiteStats(cache, probe.key, { site_today: 99, stored: 99, expiresAt: NOW - 1 }, NOW);
  const afterExpired = await loadSiteStats(db, DAY_START, NOW, { cache });
  assert.equal(afterExpired.cached, false);
  assert.equal(afterExpired.stats.site_today, 1);
  assert.equal(getQueries(), 2);

  // Write corrupt JSON
  entries.set(probe.key.url, new Response("{not-json"));
  const afterCorrupt = await loadSiteStats(db, DAY_START, NOW, { cache });
  assert.equal(afterCorrupt.cached, false);
  assert.equal(afterCorrupt.stats.site_today, 1);
  assert.equal(getQueries(), 3);
});

test("unavailable or failing Cache API falls back to SITE_STATS_SQL without throwing", async () => {
  const { db, getQueries } = setupDb([{ id: "aaaaaaaa", created_at: DAY_START + 1000, bytes: 42_000 }]);

  // Undefined cache (e.g., outside Cloudflare Workers)
  const withoutCache = await loadSiteStats(db, DAY_START, NOW, { cache: undefined });
  assert.equal(withoutCache.cached, false);
  assert.equal(withoutCache.stats.site_today, 1);
  assert.equal(withoutCache.stats.stored, 42_000);
  await writeSiteStats(undefined, withoutCache.key, withoutCache.stats, NOW);
  assert.equal(getQueries(), 1);

  // Cache whose match and put both reject
  const brokenCache: SiteStatsCache = {
    async match() {
      throw new Error("cache unavailable");
    },
    async put() {
      throw new Error("cache write failed");
    },
  };
  const withBrokenCache = await loadSiteStats(db, DAY_START, NOW, { cache: brokenCache });
  assert.equal(withBrokenCache.cached, false);
  assert.equal(withBrokenCache.stats.site_today, 1);
  await writeSiteStats(brokenCache, withBrokenCache.key, withBrokenCache.stats, NOW);
  assert.equal(getQueries(), 2);
});

test("near-cap multipart share is rejected by both storage check and D1 guard when 6 MiB is free", async () => {
  const sixMiB = 6 * 1024 * 1024;
  const { db, sqlite } = setupDb([
    { id: "seed0001", created_at: DAY_START - 10_000, status: "live", bytes: SHARE_STORAGE_BUDGET - sixMiB },
  ]);
  const { cache } = memoryCache();

  // With 6 MiB free, a 2-part share (10 MiB worst-case) is refused before insert.
  const twoPart = await reserveShare(db, "u1", ENTRY(2), NOW, { cache, createId: () => "part2001" });
  assert.deepEqual(twoPart, {
    ok: false,
    status: 503,
    error: "Links are full for today. Download the image instead.",
  });
  assert.equal((sqlite.prepare("SELECT COUNT(*) AS n FROM shares").get() as { n: number }).n, 1);

  // Even if the edge cache is stale and reports 0 bytes stored, the D1 guard
  // still rejects the 2-part share and refreshes the cache from D1.
  const probe = await loadSiteStats(db, DAY_START, NOW, { cache });
  await writeSiteStats(
    cache,
    probe.key,
    { site_today: 0, stored: 0, expiresAt: NOW + SITE_STATS_TTL_SECONDS * 1000 },
    NOW
  );
  const staleTwoPart = await reserveShare(db, "u1", ENTRY(2), NOW, { cache, createId: () => "part2002" });
  assert.deepEqual(staleTwoPart, {
    ok: false,
    status: 503,
    error: "Links are full for today. Download the image instead.",
  });
  assert.equal((sqlite.prepare("SELECT COUNT(*) AS n FROM shares").get() as { n: number }).n, 1);
  const refreshed = await loadSiteStats(db, DAY_START, NOW, { cache });
  assert.equal(refreshed.cached, true);
  assert.equal(refreshed.stats.stored, SHARE_STORAGE_BUDGET - sixMiB);

  // A 1-part share (5 MiB) still fits in the remaining 6 MiB.
  const onePart = await reserveShare(db, "u1", ENTRY(1), NOW, { cache, createId: () => "part1001" });
  assert.equal(onePart.ok, true);
  assert.equal((sqlite.prepare("SELECT COUNT(*) AS n FROM shares").get() as { n: number }).n, 2);
});

test("concurrent reservations reading the same cached balance cannot exceed storage or daily caps", async () => {
  const sixMiB = 6 * 1024 * 1024;
  const { db, sqlite } = setupDb([
    { id: "seed0001", created_at: DAY_START - 10_000, status: "live", bytes: SHARE_STORAGE_BUDGET - sixMiB },
  ]);
  const { cache: backing } = memoryCache();

  // Warm the cache so both concurrent requests read the exact same 6 MiB balance.
  const warm = await loadSiteStats(db, DAY_START, NOW, { cache: backing });
  await writeSiteStats(backing, warm.key, warm.stats, NOW);

  // Hold both cache.match calls until both arrive so they deterministically
  // observe the same cached balance before either runs INSERT_SHARE_SQL.
  let waiting = 0;
  let releaseBarrier!: () => void;
  const barrier = new Promise<void>((resolve) => {
    releaseBarrier = resolve;
  });
  const barrierCache: SiteStatsCache = {
    async match(request: Request) {
      const hit = await backing.match(request);
      waiting++;
      if (waiting === 2) {
        releaseBarrier();
      }
      await barrier;
      return hit;
    },
    put: (request, response) => backing.put(request, response),
  };

  let seq = 0;
  const nextId = () => `conc000${++seq}`;
  const [first, second] = await Promise.all([
    reserveShare(db, "u1", ENTRY(1), NOW, { cache: barrierCache, createId: nextId }),
    reserveShare(db, "u2", ENTRY(1), NOW, { cache: barrierCache, createId: nextId }),
  ]);

  const results = [first, second];
  const admitted = results.filter((r) => r.ok);
  const refused = results.filter((r) => !r.ok);
  assert.equal(admitted.length, 1);
  assert.equal(refused.length, 1);
  assert.deepEqual(refused[0], {
    ok: false,
    status: 503,
    error: "Links are full for today. Download the image instead.",
  });

  const stats = sqlite.prepare(SITE_STATS_SQL).get(DAY_START) as { site_today: number; stored: number };
  assert.equal(stats.site_today, 1);
  assert.equal(stats.stored, SHARE_STORAGE_BUDGET - sixMiB + SHARE_MAX_BYTES);
  assert.ok(stats.stored <= SHARE_STORAGE_BUDGET);
});

test("concurrent multipart and daily-cap reservations are serialized by D1", async () => {
  // Two concurrent 2-part shares (10 MiB each) with 12 MiB free: only one fits.
  const twelveMiB = 12 * 1024 * 1024;
  const { db: storageDb, sqlite: storageSqlite } = setupDb([
    { id: "seed0001", created_at: DAY_START - 10_000, status: "live", bytes: SHARE_STORAGE_BUDGET - twelveMiB },
  ]);
  const { cache: storageCache } = memoryCache();
  const warmStorage = await loadSiteStats(storageDb, DAY_START, NOW, { cache: storageCache });
  await writeSiteStats(storageCache, warmStorage.key, warmStorage.stats, NOW);

  let sSeq = 0;
  const storageResults = await Promise.all([
    reserveShare(storageDb, "u1", ENTRY(2), NOW, { cache: storageCache, createId: () => `mp00000${++sSeq}` }),
    reserveShare(storageDb, "u2", ENTRY(2), NOW, { cache: storageCache, createId: () => `mp00000${++sSeq}` }),
  ]);
  assert.equal(storageResults.filter((r) => r.ok).length, 1);
  assert.equal(
    storageResults.filter((r) => !r.ok && "status" in r && r.status === 503).length,
    1
  );
  const storageStats = storageSqlite.prepare(SITE_STATS_SQL).get(DAY_START) as { stored: number };
  assert.equal(storageStats.stored, SHARE_STORAGE_BUDGET - twelveMiB + SHARE_MAX_BYTES * 2);

  // Two concurrent requests at SHARE_SITE_DAILY_CAP - 1: only one fits.
  const dailyShares = Array.from({ length: SHARE_SITE_DAILY_CAP - 1 }, (_, i) => ({
    id: `day${String(i).padStart(5, "0")}`,
    created_at: DAY_START + i,
    status: "live",
    bytes: 100,
  }));
  const { db: dailyDb, sqlite: dailySqlite } = setupDb(dailyShares);
  const { cache: dailyCache } = memoryCache();
  const warmDaily = await loadSiteStats(dailyDb, DAY_START, NOW, { cache: dailyCache });
  await writeSiteStats(dailyCache, warmDaily.key, warmDaily.stats, NOW);

  let dSeq = 0;
  const dailyResults = await Promise.all([
    reserveShare(dailyDb, "u1", ENTRY(1), NOW, { cache: dailyCache, createId: () => `dc00000${++dSeq}` }),
    reserveShare(dailyDb, "u2", ENTRY(1), NOW, { cache: dailyCache, createId: () => `dc00000${++dSeq}` }),
  ]);
  assert.equal(dailyResults.filter((r) => r.ok).length, 1);
  assert.equal(
    dailyResults.filter((r) => !r.ok && "status" in r && r.status === 503).length,
    1
  );
  const dailyStats = dailySqlite.prepare(SITE_STATS_SQL).get(DAY_START) as { site_today: number };
  assert.equal(dailyStats.site_today, SHARE_SITE_DAILY_CAP);
});

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";

import { startOfUtcDay } from "../src/lib/time.ts";
import {
  loadSiteStats,
  type SiteStatsCache,
  type SiteStatsDb,
  writeSiteStats,
} from "../src/server/shareSiteStats.ts";
import { SHARE_MAX_BYTES, SHARE_TTL_MS, SITE_STATS_TTL_SECONDS } from "../src/server/sharesCore.ts";

const MIGRATION = ["0007_share_pages.sql", "0012_share_parts.sql"]
  .map((name) => readFileSync(new URL(`../migrations/${name}`, import.meta.url), "utf8"))
  .join("\n");

const NOW = Date.UTC(2026, 11, 1, 12, 0);
const DAY_START = startOfUtcDay(NOW);

const setupDb = (shares: { id: string; created_at: number; status?: string; bytes?: number | null; parts?: number }[]) => {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec(MIGRATION);
  const insert = sqlite.prepare(
    `INSERT INTO shares (id, user_id, created_at, expires_at, status, platform, source_url, title, alt_text, bytes, parts)
     VALUES (?, 'u1', ?, ?, ?, 'x', 'https://x.com/a/status/1', 't', 'alt', ?, ?)`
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
  const db: SiteStatsDb = {
    prepare: (sql: string) => ({
      bind: (...values: unknown[]) => ({
        async first<T>() {
          queries++;
          return (sqlite.prepare(sql).get(...(values as never[])) as T | undefined) ?? null;
        },
      }),
    }),
  };
  return { db, getQueries: () => queries };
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

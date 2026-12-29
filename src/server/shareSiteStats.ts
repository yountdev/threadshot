// Edge-cached site-wide share stats using Cloudflare's Cache API
// (caches.default), falling back to D1 SITE_STATS_SQL on cache miss or
// unavailability. Pure module with injectable cache so node tests can load it.

import { SITE_STATS_KEY, SITE_STATS_SQL, SITE_STATS_TTL_SECONDS, type ShareQuota } from "./sharesCore.ts";

export interface CachedSiteStats {
  site_today: number;
  stored: number;
  expiresAt: number;
}

export interface SiteStatsCache {
  match(request: Request): Promise<Response | undefined>;
  put(request: Request, response: Response): Promise<void>;
}

export interface SiteStatsDb {
  prepare(query: string): {
    bind(...values: unknown[]): {
      first<T>(): Promise<T | null>;
    };
  };
}

const DEFAULT_ORIGIN = "https://threadshot.app";

export const defaultSiteStatsCache = (): SiteStatsCache | undefined =>
  typeof caches === "undefined" ? undefined : caches.default;

export const siteStatsCacheRequest = (dayStart: number, origin = DEFAULT_ORIGIN) =>
  new Request(`${origin}/__${SITE_STATS_KEY.replace(/:/g, "-")}/${dayStart}`);

export const readSiteStats = async (
  cache: SiteStatsCache | undefined,
  key: Request,
  now: number
): Promise<CachedSiteStats | null> => {
  if (!cache) {
    return null;
  }
  try {
    const hit = await cache.match(key);
    if (!hit) {
      return null;
    }
    const raw = (await hit.json()) as Partial<CachedSiteStats> | null;
    if (
      raw &&
      typeof raw.site_today === "number" &&
      typeof raw.stored === "number" &&
      typeof raw.expiresAt === "number" &&
      raw.expiresAt > now
    ) {
      return raw as CachedSiteStats;
    }
  } catch {
    // Cache miss, unavailable cache, or corrupt JSON falls back to D1.
  }
  return null;
};

export const writeSiteStats = async (
  cache: SiteStatsCache | undefined,
  key: Request,
  stats: CachedSiteStats,
  now: number
): Promise<void> => {
  if (!cache) {
    return;
  }
  const ttl = Math.max(1, Math.ceil((stats.expiresAt - now) / 1000));
  const response = new Response(JSON.stringify(stats), {
    headers: {
      "Content-Type": "application/json",
      "Cache-Control": `public, s-maxage=${ttl}`,
    },
  });
  await cache.put(key, response).catch(() => undefined);
};

// Reads site-wide share stats from Cache API, falling back to D1 SITE_STATS_SQL.
export const loadSiteStats = async (
  db: SiteStatsDb,
  dayStart: number,
  now: number,
  {
    cache = defaultSiteStatsCache(),
    origin = DEFAULT_ORIGIN,
  }: { cache?: SiteStatsCache | undefined; origin?: string } = {}
): Promise<{ stats: CachedSiteStats; cached: boolean; key: Request }> => {
  const key = siteStatsCacheRequest(dayStart, origin);
  const cached = await readSiteStats(cache, key, now);
  if (cached) {
    return { stats: cached, cached: true, key };
  }
  const row =
    (await db.prepare(SITE_STATS_SQL).bind(dayStart).first<Pick<ShareQuota, "site_today" | "stored">>()) ?? {
      site_today: 0,
      stored: 0,
    };
  return {
    stats: {
      site_today: row.site_today,
      stored: row.stored,
      expiresAt: now + SITE_STATS_TTL_SECONDS * 1000,
    },
    cached: false,
    key,
  };
};

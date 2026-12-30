// Edge-cached site-wide share stats using Cloudflare's Cache API
// (caches.default), falling back to D1 SITE_STATS_SQL on cache miss or
// unavailability. Pure module with injectable cache so node tests can load it.

import { startOfUtcDay } from "../lib/time.ts";
import {
  INSERT_SHARE_SQL,
  newShareId,
  quotaRefusal,
  SHARE_MAX_BYTES,
  SHARE_TTL_MS,
  SITE_STATS_KEY,
  SITE_STATS_SQL,
  SITE_STATS_TTL_SECONDS,
  type ShareEntry,
  type ShareQuota,
  USER_QUOTA_SQL,
} from "./sharesCore.ts";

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

export interface ShareReservationDb {
  prepare(query: string): {
    bind(...values: unknown[]): {
      first<T>(): Promise<T | null>;
      run(): Promise<{ meta: { changes: number } }>;
    };
  };
}

export type ShareReservationResult =
  | { ok: true; id: string; expiresAt: number }
  | { ok: false; status: number; error: string }
  | { ok: false; unavailable: true };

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

export const querySiteStats = async (
  db: SiteStatsDb,
  dayStart: number,
  now: number
): Promise<CachedSiteStats> => {
  const row =
    (await db.prepare(SITE_STATS_SQL).bind(dayStart).first<Pick<ShareQuota, "site_today" | "stored">>()) ?? {
      site_today: 0,
      stored: 0,
    };
  return {
    site_today: row.site_today,
    stored: row.stored,
    expiresAt: now + SITE_STATS_TTL_SECONDS * 1000,
  };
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
  return {
    stats: await querySiteStats(db, dayStart, now),
    cached: false,
    key,
  };
};

// Checks user and cached site-wide quotas (including entry.parts), then
// atomically reserves the share row in D1 via INSERT_SHARE_SQL so concurrent
// requests or stale cached balances cannot exceed the storage or daily caps.
export const reserveShare = async (
  db: ShareReservationDb,
  userId: string,
  entry: ShareEntry,
  now: number,
  {
    cache = defaultSiteStatsCache(),
    origin = DEFAULT_ORIGIN,
    createId = newShareId,
  }: { cache?: SiteStatsCache | undefined; origin?: string; createId?: () => string } = {}
): Promise<ShareReservationResult> => {
  const dayStart = startOfUtcDay(now);
  const user = await db
    .prepare(USER_QUOTA_SQL)
    .bind(userId, dayStart, now)
    .first<Pick<ShareQuota, "today" | "up" | "blocked">>();
  if (!user) {
    return { ok: false, unavailable: true };
  }
  const userRefusal = quotaRefusal({ ...user, site_today: 0, stored: 0 }, entry.parts);
  if (userRefusal) {
    return { ok: false, status: userRefusal.status, error: userRefusal.error };
  }

  const { stats: site, cached, key: statsKey } = await loadSiteStats(db, dayStart, now, {
    cache,
    origin,
  });

  const refusal = quotaRefusal({ ...user, site_today: site.site_today, stored: site.stored }, entry.parts);
  if (refusal) {
    if (!cached) {
      await writeSiteStats(cache, statsKey, site, now);
    }
    return { ok: false, status: refusal.status, error: refusal.error };
  }

  const id = createId();
  const expiresAt = now + SHARE_TTL_MS;
  const inserted = await db
    .prepare(INSERT_SHARE_SQL)
    .bind(
      id,
      userId,
      entry.exportId,
      now,
      expiresAt,
      entry.platform,
      entry.sourceUrl,
      entry.title,
      entry.altText,
      dayStart,
      entry.parts
    )
    .run();
  if (inserted.meta.changes === 0) {
    const fresh = await querySiteStats(db, dayStart, now);
    await writeSiteStats(cache, statsKey, fresh, now);
    const siteRefusal = quotaRefusal(
      { today: 0, up: 0, blocked: 0, site_today: fresh.site_today, stored: fresh.stored },
      entry.parts
    );
    if (siteRefusal) {
      return { ok: false, status: siteRefusal.status, error: siteRefusal.error };
    }
    return { ok: false, status: 429, error: "You've reached your limit for links. Try again later." };
  }
  await writeSiteStats(
    cache,
    statsKey,
    {
      site_today: site.site_today + 1,
      stored: site.stored + SHARE_MAX_BYTES * entry.parts,
      expiresAt: site.expiresAt,
    },
    now
  );
  return { ok: true, id, expiresAt };
};

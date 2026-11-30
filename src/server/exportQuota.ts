// Daily caps on animated (GIF/MP4) exports, one per visitor and one for the
// whole site, counted in KV. KV is eventually consistent, so a burst across
// data centres can run a few past a cap; the per-minute limit covers that.

export const VISITOR_DAILY_LIMIT = 10;
export const SITE_DAILY_LIMIT = 200;

export interface QuotaStore {
  get(key: string): Promise<string | null>;
  put(key: string, value: string, options?: { expirationTtl?: number }): Promise<void>;
}

export type QuotaResult =
  | { available: true }
  | { available: false; reason: "visitor" | "site"; retryAfter: number };

const TTL_SECONDS = 2 * 24 * 60 * 60;

const day = (now: Date) => now.toISOString().slice(0, 10);

// Seconds until midnight UTC, when the counts start over.
const untilTomorrow = (now: Date) => {
  const next = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1);
  return Math.max(1, Math.ceil((next - now.getTime()) / 1000));
};

const count = async (store: QuotaStore, key: string) =>
  Number(await store.get(key)) || 0;

// With `spend`, an allowed export is counted against both caps.
export const checkQuota = async (
  store: QuotaStore,
  visitor: string,
  { spend = false, now = new Date() } = {}
): Promise<QuotaResult> => {
  const siteKey = `animated:${day(now)}`;
  const visitorKey = `animated:${day(now)}:${visitor}`;
  const [site, mine] = await Promise.all([
    count(store, siteKey),
    count(store, visitorKey),
  ]);
  const retryAfter = untilTomorrow(now);
  if (site >= SITE_DAILY_LIMIT) {
    return { available: false, reason: "site", retryAfter };
  }
  if (mine >= VISITOR_DAILY_LIMIT) {
    return { available: false, reason: "visitor", retryAfter };
  }
  if (spend) {
    await Promise.all([
      store.put(siteKey, String(site + 1), { expirationTtl: TTL_SECONDS }),
      store.put(visitorKey, String(mine + 1), { expirationTtl: TTL_SECONDS }),
    ]);
  }
  return { available: true };
};

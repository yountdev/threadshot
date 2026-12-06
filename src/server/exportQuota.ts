// Daily caps on animated (GIF/MP4) exports and Express Mode images, per
// account, per IP address and for the whole site, counted in KV. KV is eventually consistent, so a burst across
// data centers can run a few past a cap; the per-minute limit covers that.

import { DAY_SECONDS } from "../lib/time.ts";

export const ACCOUNT_DAILY_LIMIT = 10;
export const SITE_DAILY_LIMIT = 200;

export interface QuotaLimits {
  prefix: string;
  account: number;
  visitor: number;
  site: number;
}

export const ANIMATED_QUOTA: QuotaLimits = {
  prefix: "animated",
  account: ACCOUNT_DAILY_LIMIT,
  visitor: 30,
  site: SITE_DAILY_LIMIT,
};

// Rendered in Browser Run, whose Workers Free plan allows 10 minutes a day.
export const EXPRESS_QUOTA: QuotaLimits = {
  prefix: "express",
  account: 20,
  visitor: 30,
  site: 50,
};

export interface QuotaStore {
  get(key: string): Promise<string | null>;
  put(key: string, value: string, options?: { expirationTtl?: number }): Promise<void>;
}

export type QuotaResult =
  | { available: true }
  | { available: false; reason: "signin" | "account" | "site"; retryAfter: number };

const TTL_SECONDS = 2 * DAY_SECONDS;

const day = (now: Date) => now.toISOString().slice(0, 10);

// Seconds until midnight UTC, when the counts start over.
const untilTomorrow = (now: Date) => {
  const next = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1);
  return Math.max(1, Math.ceil((next - now.getTime()) / 1000));
};

// IP addresses are counted by a truncated one-way hash, never stored as-is.
export const visitorHash = async (visitor: string) => {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(visitor));
  return [...new Uint8Array(digest).slice(0, 16)]
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
};

const count = async (store: QuotaStore, key: string) =>
  Number(await store.get(key)) || 0;

// With `spend`, an allowed export is counted against every cap. `visitor`
// (the IP address) stops many accounts from one place draining the site cap.
export const checkQuota = async (
  store: QuotaStore,
  account: string,
  {
    spend = false,
    now = new Date(),
    visitor,
    limits = ANIMATED_QUOTA,
  }: { spend?: boolean; now?: Date; visitor?: string; limits?: QuotaLimits } = {}
): Promise<QuotaResult> => {
  const siteKey = `${limits.prefix}:${day(now)}`;
  const accountKey = `${siteKey}:user:${account}`;
  const visitorKey = visitor ? `${siteKey}:ip:${await visitorHash(visitor)}` : null;
  const [site, mine, here] = await Promise.all([
    count(store, siteKey),
    count(store, accountKey),
    visitorKey ? count(store, visitorKey) : 0,
  ]);
  const retryAfter = untilTomorrow(now);
  if (site >= limits.site) {
    return { available: false, reason: "site", retryAfter };
  }
  if (mine >= limits.account || here >= limits.visitor) {
    return { available: false, reason: "account", retryAfter };
  }
  if (spend) {
    await Promise.all([
      store.put(siteKey, String(site + 1), { expirationTtl: TTL_SECONDS }),
      store.put(accountKey, String(mine + 1), { expirationTtl: TTL_SECONDS }),
      visitorKey &&
        store.put(visitorKey, String(here + 1), { expirationTtl: TTL_SECONDS }),
    ]);
  }
  return { available: true };
};

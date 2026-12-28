// Daily caps on animated (GIF/MP4) exports and Express Mode images, per
// account, per IP address and for the whole site, enforced atomically in D1
// so concurrent requests can't bypass a cap.

import { DAY_MS } from "../lib/time.ts";
import type { CleanupDb } from "./thumbnailCleanup.ts";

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

export interface QuotaStatement {
  bind(...values: unknown[]): QuotaStatement;
  all<T = Record<string, unknown>>(): Promise<{ results: T[] }>;
}

export interface QuotaDb {
  prepare(query: string): QuotaStatement;
  batch(statements: QuotaStatement[]): Promise<{ results: unknown[] }[]>;
}

export type QuotaResult =
  | { available: true }
  | { available: false; reason: "signin" | "account" | "site"; retryAfter: number };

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

const READ_QUOTA_SQL = `SELECT bucket_type, count FROM daily_quotas
  WHERE prefix = ?1 AND day = ?2
    AND (
      (bucket_type = 'site' AND bucket_id = '')
      OR (bucket_type = 'account' AND bucket_id = ?3)
      OR (?4 IS NOT NULL AND bucket_type = 'visitor' AND bucket_id = ?4)
    )`;

// Materialises the cap check before upserting so all 2 or 3 buckets increment
// together or none do, leaving zero partial increments when any cap is hit.
const SPEND_QUOTA_SQL = `WITH
  allowed AS MATERIALIZED (
    SELECT 1 AS ok
    WHERE COALESCE((SELECT count FROM daily_quotas WHERE prefix = ?1 AND day = ?2 AND bucket_type = 'site' AND bucket_id = ''), 0) < ?5
      AND COALESCE((SELECT count FROM daily_quotas WHERE prefix = ?1 AND day = ?2 AND bucket_type = 'account' AND bucket_id = ?3), 0) < ?6
      AND (?4 IS NULL OR COALESCE((SELECT count FROM daily_quotas WHERE prefix = ?1 AND day = ?2 AND bucket_type = 'visitor' AND bucket_id = ?4), 0) < ?7)
  ),
  buckets(bucket_type, bucket_id) AS (
    VALUES ('site', ''), ('account', ?3)
    UNION ALL
    SELECT 'visitor', ?4 WHERE ?4 IS NOT NULL
  )
INSERT INTO daily_quotas (prefix, day, bucket_type, bucket_id, count)
SELECT ?1, ?2, b.bucket_type, b.bucket_id, 1
FROM buckets b
JOIN allowed ON 1 = 1
ON CONFLICT (prefix, day, bucket_type, bucket_id) DO UPDATE SET count = count + 1
RETURNING bucket_type, count`;

interface QuotaCountRow {
  bucket_type: string;
  count: number;
}

const refusalFromRows = (rows: QuotaCountRow[], limits: QuotaLimits, retryAfter: number): QuotaResult => {
  let site = 0;
  let mine = 0;
  let here = 0;
  for (const row of rows) {
    if (row.bucket_type === "site") site = row.count;
    else if (row.bucket_type === "account") mine = row.count;
    else if (row.bucket_type === "visitor") here = row.count;
  }
  if (site >= limits.site) {
    return { available: false, reason: "site", retryAfter };
  }
  if (mine >= limits.account || here >= limits.visitor) {
    return { available: false, reason: "account", retryAfter };
  }
  return { available: true };
};

// With `spend`, an allowed export is counted atomically against every cap.
// `visitor` (the client IP) stops many accounts from one place draining the
// site cap; when unavailable (null/undefined), the visitor bucket is omitted.
export const checkQuota = async (
  db: QuotaDb,
  account: string,
  {
    spend = false,
    now = new Date(),
    visitor,
    limits = ANIMATED_QUOTA,
  }: { spend?: boolean; now?: Date; visitor?: string | null; limits?: QuotaLimits } = {}
): Promise<QuotaResult> => {
  const today = day(now);
  const visitorId = visitor ? await visitorHash(visitor) : null;
  const retryAfter = untilTomorrow(now);

  if (!spend) {
    const { results } = await db
      .prepare(READ_QUOTA_SQL)
      .bind(limits.prefix, today, account, visitorId)
      .all<QuotaCountRow>();
    return refusalFromRows(results, limits, retryAfter);
  }

  const [spent, current] = await db.batch([
    db
      .prepare(SPEND_QUOTA_SQL)
      .bind(limits.prefix, today, account, visitorId, limits.site, limits.account, limits.visitor),
    db.prepare(READ_QUOTA_SQL).bind(limits.prefix, today, account, visitorId),
  ]);
  if (spent.results.length > 0) {
    return { available: true };
  }
  const refusal = refusalFromRows(current.results as QuotaCountRow[], limits, retryAfter);
  return refusal.available ? { available: false, reason: "site", retryAfter } : refusal;
};

// Nightly cleanup: drops daily quota rows older than 2 UTC days.
export const pruneDailyQuotas = async (db: CleanupDb, now = new Date()): Promise<number> => {
  const cutoff = day(new Date(now.getTime() - 2 * DAY_MS));
  const { results } = await db
    .prepare("DELETE FROM daily_quotas WHERE day < ? RETURNING day")
    .bind(cutoff)
    .all<{ day: string }>();
  return results.length;
};

// Daily caps on animated (GIF/MP4) exports and Express Mode images, per
// account, per IP address and for the whole site, counted atomically in D1.

import { DAY_MS } from "../lib/time.ts";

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

export interface QuotaDb {
  prepare(query: string): {
    bind(...values: unknown[]): {
      all<T>(): Promise<{ results: T[] }>;
    };
  };
}

export type QuotaResult =
  | { available: true }
  | { available: false; reason: "signin" | "account" | "site"; retryAfter: number };

export const QUOTA_RETENTION_DAYS = 2;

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

interface QuotaRow {
  scope: string;
  count: number;
}

const READ_COUNTS_SQL = `SELECT scope, count FROM export_quotas
  WHERE prefix = ?1 AND day = ?2
    AND ((scope = 'site' AND subject = '')
      OR (scope = 'account' AND subject = ?3)
      OR (?4 IS NOT NULL AND scope = 'visitor' AND subject = ?4))`;

// Checks every cap and increments all applicable counters in a single atomic
// SQLite statement; if any cap is already reached, zero rows are written.
const SPEND_QUOTA_SQL = `WITH targets(scope, subject) AS (
  SELECT 'site', ''
  UNION ALL SELECT 'account', ?4
  UNION ALL SELECT 'visitor', ?6 WHERE ?6 IS NOT NULL
)
INSERT INTO export_quotas (prefix, day, scope, subject, count)
SELECT ?1, ?2, targets.scope, targets.subject, 1
FROM targets
WHERE COALESCE((SELECT count FROM export_quotas WHERE prefix = ?1 AND day = ?2 AND scope = 'site' AND subject = ''), 0) < ?3
  AND COALESCE((SELECT count FROM export_quotas WHERE prefix = ?1 AND day = ?2 AND scope = 'account' AND subject = ?4), 0) < ?5
  AND (?6 IS NULL OR COALESCE((SELECT count FROM export_quotas WHERE prefix = ?1 AND day = ?2 AND scope = 'visitor' AND subject = ?6), 0) < ?7)
ON CONFLICT(prefix, day, scope, subject) DO UPDATE SET count = count + 1
RETURNING scope, count`;

const readCounts = async (
  db: QuotaDb,
  prefix: string,
  utcDay: string,
  account: string,
  visitorId: string | null
) => {
  const { results } = await db
    .prepare(READ_COUNTS_SQL)
    .bind(prefix, utcDay, account, visitorId)
    .all<QuotaRow>();
  let site = 0;
  let mine = 0;
  let here = 0;
  for (const row of results) {
    if (row.scope === "site") {
      site = row.count;
    } else if (row.scope === "account") {
      mine = row.count;
    } else if (row.scope === "visitor") {
      here = row.count;
    }
  }
  return { site, mine, here };
};

// With `spend`, an allowed export is counted atomically against every cap.
// `visitor` (the IP address) stops many accounts from one place draining the site cap.
export const checkQuota = async (
  db: QuotaDb,
  account: string,
  {
    spend = false,
    now = new Date(),
    visitor,
    limits = ANIMATED_QUOTA,
  }: { spend?: boolean; now?: Date; visitor?: string; limits?: QuotaLimits } = {}
): Promise<QuotaResult> => {
  const utcDay = day(now);
  const visitorId = visitor ? await visitorHash(visitor) : null;
  const retryAfter = untilTomorrow(now);

  if (spend) {
    const { results } = await db
      .prepare(SPEND_QUOTA_SQL)
      .bind(limits.prefix, utcDay, limits.site, account, limits.account, visitorId, limits.visitor)
      .all<QuotaRow>();
    if (results.length > 0) {
      return { available: true };
    }
    const { site } = await readCounts(db, limits.prefix, utcDay, account, visitorId);
    return {
      available: false,
      reason: site >= limits.site ? "site" : "account",
      retryAfter,
    };
  }

  const { site, mine, here } = await readCounts(db, limits.prefix, utcDay, account, visitorId);
  if (site >= limits.site) {
    return { available: false, reason: "site", retryAfter };
  }
  if (mine >= limits.account || here >= limits.visitor) {
    return { available: false, reason: "account", retryAfter };
  }
  return { available: true };
};

// Deletes quota counter rows older than QUOTA_RETENTION_DAYS UTC days so the
// table stays bounded.
export const pruneExportQuotas = async (db: QuotaDb, now = new Date()): Promise<number> => {
  const cutoff = day(new Date(now.getTime() - QUOTA_RETENTION_DAYS * DAY_MS));
  const { results } = await db
    .prepare("DELETE FROM export_quotas WHERE day < ? RETURNING day")
    .bind(cutoff)
    .all<{ day: string }>();
  return results.length;
};

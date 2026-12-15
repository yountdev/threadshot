// Admin stats: SQL for Workers Analytics Engine, a cached reader, and the D1
// account counts. Pure helpers only at module level so node tests can import it.

import { sha256Hex } from "./authCore.ts";

export const RANGES = [7, 30, 90] as const;
export type Range = (typeof RANGES)[number];

export const clampDays = (value: unknown): Range => {
  const days = Number(value);
  return (RANGES as readonly number[]).includes(days) ? (days as Range) : 30;
};

export const isAdmin = (userId: string | null, list: string | undefined) =>
  !!userId &&
  (list ?? "")
    .split(",")
    .map((id) => id.trim())
    .filter(Boolean)
    .includes(userId);

// Accounts that may export videos up to 5 minutes long: LONG_VIDEO_USER_IDS,
// or the admins when it isn't set.
export const canExportLongVideos = (
  userId: string | null,
  vars: { LONG_VIDEO_USER_IDS?: string; ADMIN_USER_IDS?: string }
) => isAdmin(userId, vars.LONG_VIDEO_USER_IDS?.trim() ? vars.LONG_VIDEO_USER_IDS : vars.ADMIN_USER_IDS);

const DATASET_PATTERN = /^[a-z0-9_]+$/;

// Every query weights by sampling: _sample_interval times the event's own weight.
const WEIGHT = "SUM(_sample_interval * double2)";

const header = (dataset: string, days: unknown) => {
  if (typeof dataset !== "string" || !DATASET_PATTERN.test(dataset)) {
    throw new Error("Invalid dataset name");
  }
  return { dataset, days: clampDays(days) };
};

// Whole UTC days: today and the days before it, so charts and totals agree.
const since = (days: number) =>
  `toStartOfInterval(timestamp, INTERVAL '1' DAY) > NOW() - INTERVAL '${days}' DAY`;

export const dailyExportsSql = (dataset: string, range: unknown) => {
  const { dataset: ds, days } = header(dataset, range);
  return `SELECT toStartOfInterval(timestamp, INTERVAL '1' DAY) AS day, blob1 AS kind, ${WEIGHT} AS events FROM ${ds} WHERE index1 = 'export' AND blob3 = 'ok' AND ${since(days)} GROUP BY day, kind ORDER BY day`;
};

// One pass over successful exports, grouped by every breakdown at once; the
// page sums it per dimension.
export const breakdownSql = (dataset: string, range: unknown) => {
  const { dataset: ds, days } = header(dataset, range);
  return `SELECT blob2 AS source, blob6 AS style, blob7 AS frame, blob9 AS device, blob8 AS signed_in, ${WEIGHT} AS events FROM ${ds} WHERE index1 = 'export' AND blob3 = 'ok' AND ${since(days)} GROUP BY source, style, frame, device, signed_in`;
};

export const outcomesSql = (dataset: string, range: unknown) => {
  const { dataset: ds, days } = header(dataset, range);
  return `SELECT blob3 AS outcome, blob4 AS reason, ${WEIGHT} AS events FROM ${ds} WHERE index1 = 'export' AND ${since(days)} GROUP BY outcome, reason`;
};

export const animatedSql = (dataset: string, range: unknown) => {
  const { dataset: ds, days } = header(dataset, range);
  return `SELECT toStartOfInterval(timestamp, INTERVAL '1' DAY) AS day, blob1 AS result, ${WEIGHT} AS events FROM ${ds} WHERE index1 = 'animated' AND ${since(days)} GROUP BY day, result ORDER BY day`;
};

// Loads put the source in blob1, exports in blob2.
export const funnelSql = (dataset: string, range: unknown) => {
  const { dataset: ds, days } = header(dataset, range);
  return `SELECT index1 AS kind, if(index1 = 'load', blob1, blob2) AS source, ${WEIGHT} AS events FROM ${ds} WHERE (index1 = 'load' OR (index1 = 'export' AND blob3 = 'ok')) AND if(index1 = 'load', blob1, blob2) != 'sample' AND ${since(days)} GROUP BY kind, source`;
};

export const statsQueries = (dataset: string, range: unknown) => ({
  daily: dailyExportsSql(dataset, range),
  breakdown: breakdownSql(dataset, range),
  outcomes: outcomesSql(dataset, range),
  animated: animatedSql(dataset, range),
  funnel: funnelSql(dataset, range),
});

export type Row = Record<string, string | number>;
export type QueryResult = { ok: true; rows: Row[] } | { ok: false; error: string };

export interface AnalyticsEnv {
  CF_ACCOUNT_ID: string;
  ANALYTICS_READ_TOKEN?: string;
}

const toNumbers = (row: Record<string, unknown>): Row =>
  Object.fromEntries(
    Object.entries(row).map(([key, value]) => [
      key,
      typeof value === "string" && /^-?\d+(\.\d+)?$/.test(value) ? Number(value) : String(value ?? ""),
    ])
  );

const CACHE_SECONDS = 300;

// Plain sentences for the admin page; the raw API reply only goes to the Worker logs.
const AUTH_FAILURE = /"code":\s*(9106|9109|10000|10001)\b|authentication/i;

export const describeFailure = (status: number, detail = "") => {
  if (status === 401 || status === 403 || AUTH_FAILURE.test(detail)) {
    return "Cloudflare turned down the ANALYTICS_READ_TOKEN secret. It may have expired, been rolled or deleted, or lack the Account Analytics Read permission. Create a new token with that permission and set it again.";
  }
  if (status === 429) {
    return "Cloudflare is rate limiting stats queries right now. Try again in a minute.";
  }
  if (status >= 500) {
    return "Analytics Engine is having trouble right now. Try again in a few minutes.";
  }
  if (status === 0) {
    return "Could not reach Analytics Engine. Try again in a few minutes.";
  }
  if (status === 200) {
    return "Analytics Engine sent back a reply that could not be read. Try again in a few minutes.";
  }
  return `Analytics Engine could not run the stats queries (status ${status}). Details are in the Worker logs.`;
};

const runQuery = async (sql: string, env: AnalyticsEnv, origin = "https://threadshot.app"): Promise<QueryResult> => {
  try {
    if (!env.ANALYTICS_READ_TOKEN) {
      return { ok: false, error: "ANALYTICS_READ_TOKEN is not set" };
    }
    const cache = typeof caches === "undefined" ? undefined : caches.default;
    const key = new Request(`${origin}/__admin-stats?q=${await sha256Hex(sql)}`);
    const hit = await cache?.match(key);
    if (hit) {
      return { ok: true, rows: (await hit.json()) as Row[] };
    }
    const response = await fetch(
      `https://api.cloudflare.com/client/v4/accounts/${env.CF_ACCOUNT_ID}/analytics_engine/sql`,
      {
        method: "POST",
        headers: { Authorization: `Bearer ${env.ANALYTICS_READ_TOKEN}`, "Content-Type": "text/plain" },
        body: sql,
        signal: AbortSignal.timeout(10_000),
      }
    );
    if (!response.ok) {
      const detail = (await response.text()).slice(0, 200);
      console.error(`Analytics Engine answered ${response.status}: ${detail}`);
      return { ok: false, error: describeFailure(response.status, detail) };
    }
    const body = (await response.json().catch(() => null)) as {
      data?: Record<string, unknown>[];
    } | null;
    if (!body) {
      return { ok: false, error: describeFailure(200) };
    }
    const rows = (body.data ?? []).map(toNumbers);
    await cache
      ?.put(
        key,
        new Response(JSON.stringify(rows), {
          headers: {
            "Content-Type": "application/json",
            "Cache-Control": `public, s-maxage=${CACHE_SECONDS}`,
          },
        })
      )
      .catch(() => {});
    return { ok: true, rows };
  } catch (error) {
    console.error("Analytics Engine query failed", error);
    return { ok: false, error: describeFailure(0) };
  }
};

export interface Stats {
  daily: Row[];
  breakdown: Row[];
  outcomes: Row[];
  animated: Row[];
  funnel: Row[];
}

export const loadStats = async (
  dataset: string,
  range: unknown,
  env: AnalyticsEnv,
  origin = "https://threadshot.app"
) => {
  const queries = statsQueries(dataset, range);
  const names = Object.keys(queries) as (keyof Stats)[];
  const results = await Promise.all(names.map((name) => runQuery(queries[name], env, origin)));
  const failed = results.find((result) => !result.ok);
  if (failed && !failed.ok) {
    return { ok: false as const, error: failed.error };
  }
  const stats = Object.fromEntries(
    names.map((name, i) => [name, (results[i] as { rows: Row[] }).rows])
  ) as unknown as Stats;
  return { ok: true as const, stats };
};

// Sums `events` per value of one column, largest first.
export const sumBy = (rows: Row[], column: string, only?: (row: Row) => boolean) => {
  const totals = new Map<string, number>();
  for (const row of rows) {
    if (only && !only(row)) {
      continue;
    }
    const label = String(row[column] ?? "");
    totals.set(label, (totals.get(label) ?? 0) + Number(row.events || 0));
  }
  return [...totals.entries()]
    .map(([label, value]) => ({ label, value }))
    .sort((a, b) => b.value - a.value);
};

// Every day in the range, oldest first, so quiet days show as gaps.
export const dayKeys = (days: number, now = new Date()) =>
  Array.from({ length: days }, (_, i) => {
    const date = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - (days - 1 - i)));
    return date.toISOString().slice(0, 10);
  });

export const dailySeries = (rows: Row[], column: string, keys: string[], series: readonly string[]) =>
  keys.map((day) => {
    const values = Object.fromEntries(series.map((name) => [name, 0]));
    for (const row of rows) {
      if (String(row.day).slice(0, 10) === day && String(row[column]) in values) {
        values[String(row[column])] += Number(row.events || 0);
      }
    }
    return { day, values };
  });

export interface AccountCounts {
  total: number;
  historyOn: number;
  thumbnailsOn: number;
  // Oldest week first; the last entry is the most recent 7 days.
  weeks: number[];
}

const WEEK_MS = 7 * 24 * 3600 * 1000;
const WEEKS = 8;

export const accountCounts = async (db: D1Database, now = Date.now()): Promise<AccountCounts> => {
  const [totals, weekly] = await db.batch([
    db.prepare(
      "SELECT COUNT(*) AS total, COALESCE(SUM(history_enabled), 0) AS history_on, COALESCE(SUM(thumbnails_enabled), 0) AS thumbnails_on FROM users"
    ),
    db
      .prepare(
        "SELECT CAST((? - created_at) / ? AS INTEGER) AS week, COUNT(*) AS events FROM users WHERE created_at > ? GROUP BY week"
      )
      .bind(now, WEEK_MS, now - WEEKS * WEEK_MS),
  ]);
  const first = (totals.results[0] ?? {}) as Record<string, number>;
  const weeks = Array<number>(WEEKS).fill(0);
  for (const row of weekly.results as { week: number; events: number }[]) {
    if (row.week >= 0 && row.week < WEEKS) {
      weeks[WEEKS - 1 - row.week] = row.events;
    }
  }
  return {
    total: first.total ?? 0,
    historyOn: first.history_on ?? 0,
    thumbnailsOn: first.thumbnails_on ?? 0,
    weeks,
  };
};

// Dev-only sample numbers in the same row shape the queries return.
export const mockStats = (range: unknown): Stats => {
  const days = clampDays(range);
  const keys = dayKeys(days);
  const daily: Row[] = [];
  const animated: Row[] = [];
  keys.forEach((day, i) => {
    const wave = 1 + 0.4 * Math.sin(i / 2.3) + (i / days) * 0.6;
    const at = `${day} 00:00:00`;
    daily.push({ day: at, kind: "png", events: Math.round(140 * wave) });
    daily.push({ day: at, kind: "gif", events: Math.round(22 * wave) });
    daily.push({ day: at, kind: "mp4", events: Math.round(14 * wave) });
    if (i % 3) {
      daily.push({ day: at, kind: "gif-video", events: Math.round(5 * wave) });
    }
    animated.push({ day: at, result: "granted", events: Math.round(30 * wave) });
    animated.push({ day: at, result: "signin", events: Math.round(9 * wave) });
    if (i % 2) {
      animated.push({ day: at, result: "account", events: Math.round(4 * wave) });
    }
    if (i % 5 === 0) {
      animated.push({ day: at, result: "site", events: 3 });
    }
  });
  const scale = days / 30;
  const dims: [string, string, string, string, string, number][] = [
    ["x", "classic", "off", "touch", "no", 2100],
    ["x", "classic", "instagram", "touch", "no", 700],
    ["reddit", "dark", "off", "desktop", "yes", 1300],
    ["reddit", "classic", "story", "touch", "no", 600],
    ["hn", "saved", "x", "desktop", "yes", 420],
    ["bsky", "custom", "off", "touch", "no", 380],
    ["mastodon", "dark", "linkedin", "desktop", "no", 150],
    ["sample", "classic", "off", "desktop", "no", 260],
  ];
  const breakdown = dims.map(([source, style, frame, device, signed_in, events]) => ({
    source, style, frame, device, signed_in, events: Math.round(events * scale),
  }));
  const outcomes: Row[] = [
    { outcome: "ok", reason: "none", events: Math.round(5900 * scale) },
    { outcome: "error", reason: "render", events: Math.round(150 * scale) },
    { outcome: "error", reason: "video-length", events: Math.round(70 * scale) },
    { outcome: "error", reason: "limit", events: Math.round(90 * scale) },
    { outcome: "error", reason: "share-failed", events: Math.round(40 * scale) },
    { outcome: "cancelled", reason: "none", events: Math.round(210 * scale) },
  ];
  const loads: [string, number][] = [["x", 6200], ["reddit", 4100], ["hn", 900], ["bsky", 1100], ["mastodon", 500]];
  const exported: [string, number][] = [["x", 2800], ["reddit", 1900], ["hn", 420], ["bsky", 380], ["mastodon", 150]];
  const funnel: Row[] = [
    ...loads.map(([source, events]) => ({ kind: "load", source, events: Math.round(events * scale) })),
    ...exported.map(([source, events]) => ({ kind: "export", source, events: Math.round(events * scale) })),
  ];
  return { daily, breakdown, outcomes, animated, funnel };
};

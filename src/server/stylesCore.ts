// Saved style helpers with no Worker bindings, so the tests can load them.

import { startOfUtcDay } from "./historyCore.ts";

export const STYLES_MAX = 20;
export const STYLE_NAME_MAX = 40;
// Saves and deletes per account per UTC day. Workers Free stops D1 for the
// day at 100,000 rows written across the whole site.
export const STYLE_DAILY_WRITES = 100;

export interface StyleRow {
  id: string;
  name: string;
  settings: string;
  created_at: number;
  updated_at: number;
}

export interface SavedStyle {
  id: string;
  name: string;
  settings: Record<string, unknown>;
  createdAt: number;
  updatedAt: number;
}

export const cleanStyleName = (input: unknown) => {
  if (typeof input !== "string") {
    return null;
  }
  // eslint-disable-next-line no-control-regex
  const name = input.replace(/[\u0000-\u001f\u007f]/g, "").replace(/\s+/g, " ").trim();
  return name && name.length <= STYLE_NAME_MAX ? name : null;
};

export const toStyle = (row: StyleRow): SavedStyle => {
  let settings: Record<string, unknown> = {};
  try {
    const parsed = JSON.parse(row.settings);
    settings = parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    // A broken row still lists, so it can be deleted.
  }
  return {
    id: row.id,
    name: row.name,
    settings,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
};

// The day a write counts toward: the UTC day number.
export const styleWriteDay = (now: number) => Math.floor(startOfUtcDay(now) / 86_400_000);

// Counts one write and returns the new count. It stops one past the cap, so
// a run of refused writes can't grow it.
export const countWriteSql = `UPDATE users SET
  style_writes = CASE WHEN style_writes_day = ?1 THEN MIN(style_writes + 1, ${STYLE_DAILY_WRITES + 1}) ELSE 1 END,
  style_writes_day = ?1
  WHERE id = ?2 RETURNING style_writes`;

// True while the account is within today's writes, after countWriteSql ran.
export const withinWritesSql = `(SELECT style_writes FROM users WHERE id = ?) <= ${STYLE_DAILY_WRITES}`;

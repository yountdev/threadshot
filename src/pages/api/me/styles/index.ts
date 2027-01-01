import type { APIRoute } from "astro";

import { utcDay } from "../../../../lib/time";
import {
  nowMs,
  requireUser,
  sanitizedSettingsJson,
  unavailable,
} from "../../../../server/accounts";
import { randomToken } from "../../../../server/authCore";
import { limitVisitor } from "../../../../server/edge";
import { fail, json, readJson } from "../../../../server/http";
import {
  cleanStyleName,
  countWriteSql,
  STYLE_DAILY_WRITES,
  STYLES_MAX,
  type StyleRow,
  toStyle,
  withinWritesSql,
} from "../../../../server/stylesCore";

export const GET: APIRoute = async (context) => {
  const auth = await requireUser(context);
  if (auth instanceof Response) {
    return auth;
  }
  try {
    const { results } = await auth.db
      .prepare(
        `SELECT id, name, settings, created_at, updated_at FROM styles
         WHERE user_id = ? ORDER BY created_at, id LIMIT ?`
      )
      .bind(auth.userId, STYLES_MAX)
      .all<StyleRow>();
    return json({ styles: results.map(toStyle), max: STYLES_MAX });
  } catch {
    return unavailable();
  }
};

// Saves the editor options under a name. A name that's already taken, in any
// letter case, gets the new options.
export const POST: APIRoute = async (context) => {
  const auth = await requireUser(context);
  if (auth instanceof Response) {
    return auth;
  }
  // Shares the history limiter, keyed apart from it.
  if ((await limitVisitor("HISTORY_LIMIT", context, `styles:${auth.userId}`)) > 0) {
    return fail(429, "Too many saves at once. Try again in a minute.");
  }
  const body = await readJson(context.request);
  if (body instanceof Response) {
    return body;
  }
  const name = cleanStyleName(body.name);
  if (!name) {
    return fail(400, "Give the style a name of up to 40 characters.");
  }
  const settings = sanitizedSettingsJson(body.settings);
  if (!settings) {
    return fail(400, "Those settings can't be saved.");
  }
  const now = nowMs();
  try {
    const [counted, saved] = await auth.db.batch([
      auth.db.prepare(countWriteSql).bind(utcDay(now), auth.userId),
      auth.db
        .prepare(
          `INSERT INTO styles (id, user_id, name, settings, created_at, updated_at)
           SELECT ?, ?, ?, ?, ?, ?
           WHERE ${withinWritesSql}
             AND ((SELECT COUNT(*) FROM styles WHERE user_id = ?) < ?
               OR EXISTS (SELECT 1 FROM styles WHERE user_id = ? AND name = ?))
           ON CONFLICT (user_id, name) DO UPDATE SET
             name = excluded.name, settings = excluded.settings, updated_at = excluded.updated_at
           RETURNING id, name, settings, created_at, updated_at`
        )
        .bind(
          randomToken(12),
          auth.userId,
          name,
          settings,
          now,
          now,
          auth.userId,
          auth.userId,
          STYLES_MAX,
          auth.userId,
          name
        ),
    ]);
    const row = saved.results[0] as StyleRow | undefined;
    if (row) {
      return json({ style: toStyle(row) });
    }
    const writes = (counted.results[0] as { style_writes: number } | undefined)?.style_writes ?? 0;
    return writes > STYLE_DAILY_WRITES
      ? fail(429, "That's a lot of saving for one day. Try again tomorrow.")
      : fail(409, `You have ${STYLES_MAX} styles. Delete one to save another.`);
  } catch {
    return unavailable();
  }
};

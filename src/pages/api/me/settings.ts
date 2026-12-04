import type { APIRoute } from "astro";

import { nowMs, requireUser, sanitizedSettingsJson, unavailable } from "../../../server/accounts";
import { fail, json, readJson } from "../../../server/http";

// Saves "Save as default" to the account. The last save wins.
export const PUT: APIRoute = async (context) => {
  const auth = await requireUser(context);
  if (auth instanceof Response) {
    return auth;
  }
  const settings = sanitizedSettingsJson((await readJson(context.request)).settings);
  if (!settings) {
    return fail(400, "Those settings can't be saved.");
  }
  try {
    const row = await auth.db
      .prepare(
        `INSERT INTO user_settings (user_id, settings, version, updated_at) VALUES (?, ?, 1, ?)
         ON CONFLICT(user_id) DO UPDATE SET settings = excluded.settings,
           version = user_settings.version + 1, updated_at = excluded.updated_at
         RETURNING version`
      )
      .bind(auth.userId, settings, nowMs())
      .first<{ version: number }>();
    return json({ version: row?.version ?? 1 });
  } catch {
    return unavailable();
  }
};

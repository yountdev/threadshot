import type { APIRoute } from "astro";

import { requireUser, unavailable } from "../../../server/accounts";
import { type ExportRow, toExport } from "../../../server/historyCore";
import { type StyleRow, toStyle } from "../../../server/stylesCore";

// Everything the account holds, as a JSON download. Thumbnails stay out of
// the file; each entry says whether it has one. Passkey public keys and
// hashes are left out: they're only useful to the server.
export const GET: APIRoute = async (context) => {
  const auth = await requireUser(context);
  if (auth instanceof Response) {
    return auth;
  }
  try {
    const [user, settings, passkeys, exports, styles] = await auth.db.batch([
      auth.db.prepare("SELECT created_at, history_enabled, thumbnails_enabled FROM users WHERE id = ?").bind(auth.userId),
      auth.db.prepare("SELECT settings, updated_at FROM user_settings WHERE user_id = ?").bind(auth.userId),
      auth.db
        .prepare("SELECT name, created_at, last_used_at FROM passkeys WHERE user_id = ? ORDER BY created_at")
        .bind(auth.userId),
      auth.db
        .prepare(
          `SELECT id, created_at, platform, source_url, title, kind, settings, has_thumbnail FROM exports
           WHERE user_id = ? ORDER BY created_at DESC, id DESC`
        )
        .bind(auth.userId),
      auth.db
        .prepare("SELECT id, name, settings, created_at, updated_at FROM styles WHERE user_id = ? ORDER BY created_at, id")
        .bind(auth.userId),
    ]);
    const userRow = user.results[0] as
      | { created_at: number; history_enabled: number; thumbnails_enabled: number }
      | undefined;
    const settingsRow = settings.results[0] as { settings: string; updated_at: number } | undefined;
    const iso = (ms: number | null) => (ms === null ? null : new Date(ms).toISOString());
    const data = {
      exportedAt: new Date().toISOString(),
      account: {
        createdAt: iso(userRow?.created_at ?? null),
        historyEnabled: userRow?.history_enabled === 1,
        thumbnailsEnabled: userRow?.thumbnails_enabled === 1,
      },
      defaultSettings: settingsRow
        ? { updatedAt: iso(settingsRow.updated_at), settings: JSON.parse(settingsRow.settings) }
        : null,
      passkeys: (passkeys.results as { name: string; created_at: number; last_used_at: number | null }[]).map(
        (row) => ({ name: row.name, createdAt: iso(row.created_at), lastUsedAt: iso(row.last_used_at) })
      ),
      styles: (styles.results as unknown as StyleRow[]).map((row) => {
        const { name, settings } = toStyle(row);
        return { name, settings, createdAt: iso(row.created_at), updatedAt: iso(row.updated_at) };
      }),
      exports: (exports.results as unknown as ExportRow[]).map((row) => ({
        ...toExport(row),
        createdAt: iso(row.created_at),
      })),
    };
    return new Response(JSON.stringify(data, null, 2), {
      headers: {
        "Content-Type": "application/json",
        "Content-Disposition": 'attachment; filename="threadshot-account.json"',
        "Cache-Control": "no-store",
      },
    });
  } catch {
    return unavailable();
  }
};

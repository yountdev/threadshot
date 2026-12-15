import type { APIRoute } from "astro";

import { requireUser, unavailable } from "../../../server/accounts";
import { limitVisitor } from "../../../server/edge";
import { fail } from "../../../server/http";
import { EXPORT_COLUMNS, type ExportRow, toExport } from "../../../server/historyCore";
import { type StyleRow, toStyle } from "../../../server/stylesCore";

// Everything the account holds, as a JSON download. Thumbnails stay out of
// the file; each entry says whether it has one. Passkey public keys and
// hashes are left out: they're only useful to the server.
export const GET: APIRoute = async (context) => {
  const auth = await requireUser(context);
  if (auth instanceof Response) {
    return auth;
  }
  if ((await limitVisitor("ACCOUNT_LIMIT", context, `data:${auth.userId}`)) > 0) {
    return fail(429, "Too many requests at once. Try again in a minute.");
  }
  try {
    const [user, settings, passkeys, exports, styles, shares, shortcutKey] = await auth.db.batch([
      auth.db
        .prepare(
          "SELECT created_at, history_enabled, thumbnails_enabled, photo_upload_enabled, photo_upload_url FROM users WHERE id = ?"
        )
        .bind(auth.userId),
      auth.db.prepare("SELECT settings, updated_at FROM user_settings WHERE user_id = ?").bind(auth.userId),
      auth.db
        .prepare("SELECT name, created_at, last_used_at FROM passkeys WHERE user_id = ? ORDER BY created_at")
        .bind(auth.userId),
      auth.db
        .prepare(
          `SELECT ${EXPORT_COLUMNS} FROM exports
           WHERE user_id = ? ORDER BY created_at DESC, id DESC`
        )
        .bind(auth.userId),
      auth.db
        .prepare("SELECT id, name, settings, created_at, updated_at FROM styles WHERE user_id = ? ORDER BY created_at, id")
        .bind(auth.userId),
      auth.db
        .prepare(
          `SELECT id, created_at, expires_at, status, source_url, title, alt_text FROM shares
           WHERE user_id = ? ORDER BY created_at DESC`
        )
        .bind(auth.userId),
      auth.db.prepare("SELECT created_at, last_used_at FROM shortcut_keys WHERE user_id = ?").bind(auth.userId),
    ]);
    const userRow = user.results[0] as
      | {
          created_at: number;
          history_enabled: number;
          thumbnails_enabled: number;
          photo_upload_enabled: number;
          photo_upload_url: string | null;
        }
      | undefined;
    const settingsRow = settings.results[0] as { settings: string; updated_at: number } | undefined;
    const iso = (ms: number | null) => (ms === null ? null : new Date(ms).toISOString());
    const data = {
      exportedAt: new Date().toISOString(),
      account: {
        createdAt: iso(userRow?.created_at ?? null),
        historyEnabled: userRow?.history_enabled === 1,
        thumbnailsEnabled: userRow?.thumbnails_enabled === 1,
        photoUploadEnabled: userRow?.photo_upload_enabled === 1,
        photoUploadUrl: userRow?.photo_upload_url ?? null,
      },
      defaultSettings: settingsRow
        ? { updatedAt: iso(settingsRow.updated_at), settings: JSON.parse(settingsRow.settings) }
        : null,
      passkeys: (passkeys.results as { name: string; created_at: number; last_used_at: number | null }[]).map(
        (row) => ({ name: row.name, createdAt: iso(row.created_at), lastUsedAt: iso(row.last_used_at) })
      ),
      styles: (styles.results as StyleRow[]).map((row) => {
        const { name, settings } = toStyle(row);
        return { name, settings, createdAt: iso(row.created_at), updatedAt: iso(row.updated_at) };
      }),
      publicLinks: (
        shares.results as {
          id: string;
          created_at: number;
          expires_at: number;
          status: string;
          source_url: string;
          title: string;
          alt_text: string;
        }[]
      ).map((row) => ({
        link: new URL(`/s/${row.id}`, context.url).href,
        status: row.status,
        createdAt: iso(row.created_at),
        expiresAt: iso(row.expires_at),
        sourceUrl: row.source_url,
        title: row.title,
        altText: row.alt_text,
      })),
      shortcutKey: (() => {
        const row = shortcutKey.results[0] as { created_at: number; last_used_at: number | null } | undefined;
        return row ? { createdAt: iso(row.created_at), lastUsedAt: iso(row.last_used_at) } : null;
      })(),
      exports: (exports.results as ExportRow[]).map((row) => ({
        ...toExport(row),
        createdAt: iso(row.created_at),
        pinnedAt: iso(row.pinned_at),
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

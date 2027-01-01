import type { APIRoute } from "astro";
import { env } from "cloudflare:workers";

import {
  clearSessionCookies,
  currentUserId,
  database,
  isAllowedRequest,
  requireUser,
  turnstileSiteKey,
  unavailable,
} from "../../../server/accounts";
import { canExportLongVideos, isAdmin } from "../../../server/adminStats";
import { limitVisitor } from "../../../server/edge";
import { fail, json, readJson } from "../../../server/http";
import { deleteAllThumbnails, thumbnailStore } from "../../../server/thumbnails";
import { deleteShareImages, deleteSharesSql, ERASE_SHARES_SQL, type ShareImages } from "../../../server/shares";
import { releaseShareBytesSql } from "../../../server/sharesCore";

interface PasskeyRow {
  id: string;
  name: string;
  backed_up: number;
  created_at: number;
  last_used_at: number | null;
}

// Who is signed in, with their settings, passkeys and recovery code count.
export const GET: APIRoute = async (context) => {
  if (!isAllowedRequest(context)) {
    return fail(403, "Cross-site requests are not allowed.");
  }
  const db = database();
  if (!db) {
    return json({ available: false, user: null });
  }
  try {
    const userId = await currentUserId(db, context);
    if (!userId) {
      return json({ available: true, user: null, turnstileSiteKey: turnstileSiteKey() });
    }
    const [user, settings, passkeys, codes, shortcutKey] = await db.batch([
      db
        .prepare("SELECT created_at, history_enabled, thumbnails_enabled, photo_upload_enabled FROM users WHERE id = ?")
        .bind(userId),
      db.prepare("SELECT settings, version FROM user_settings WHERE user_id = ?").bind(userId),
      db
        .prepare(
          "SELECT id, name, backed_up, created_at, last_used_at FROM passkeys WHERE user_id = ? ORDER BY created_at"
        )
        .bind(userId),
      db
        .prepare(
          "SELECT COUNT(*) AS left FROM recovery_codes WHERE user_id = ? AND used_at IS NULL"
        )
        .bind(userId),
      db.prepare("SELECT created_at, last_used_at FROM shortcut_keys WHERE user_id = ?").bind(userId),
    ]);
    const userRow = user.results[0] as
      | { created_at: number; history_enabled: number; thumbnails_enabled: number; photo_upload_enabled: number }
      | undefined;
    if (!userRow) {
      return json({ available: true, user: null, turnstileSiteKey: turnstileSiteKey() });
    }
    const settingsRow = settings.results[0] as { settings: string; version: number } | undefined;
    const keyRow = shortcutKey.results[0] as { created_at: number; last_used_at: number | null } | undefined;
    return json({
      available: true,
      user: {
        createdAt: userRow.created_at,
        historyEnabled: userRow.history_enabled === 1,
        thumbnailsEnabled: userRow.thumbnails_enabled === 1,
        thumbnailsAvailable: thumbnailStore() !== null,
        photoUploadEnabled: userRow.photo_upload_enabled === 1,
        isAdmin: isAdmin(userId, env.ADMIN_USER_IDS),
        longVideos: canExportLongVideos(userId, env),
        settings: settingsRow ? JSON.parse(settingsRow.settings) : null,
        settingsVersion: settingsRow?.version ?? 0,
        passkeys: (passkeys.results as PasskeyRow[]).map((row) => ({
          id: row.id,
          name: row.name,
          synced: row.backed_up === 1,
          createdAt: row.created_at,
          lastUsedAt: row.last_used_at,
        })),
        recoveryCodesLeft: (codes.results[0] as { left: number } | undefined)?.left ?? 0,
        shortcutKey: keyRow ? { createdAt: keyRow.created_at, lastUsedAt: keyRow.last_used_at } : null,
      },
    });
  } catch {
    return json({ available: false, user: null });
  }
};

export const PATCH: APIRoute = async (context) => {
  const auth = await requireUser(context);
  if (auth instanceof Response) {
    return auth;
  }
  if ((await limitVisitor("ACCOUNT_LIMIT", context, `account:${auth.userId}`)) > 0) {
    return fail(429, "Too many changes at once. Try again in a minute.");
  }
  const body = await readJson(context.request);
  if (body instanceof Response) {
    return body;
  }
  const historyEnabled = typeof body.historyEnabled === "boolean" ? body.historyEnabled : undefined;
  const thumbnailsEnabled = typeof body.thumbnailsEnabled === "boolean" ? body.thumbnailsEnabled : undefined;
  const photoUploadEnabled = typeof body.photoUploadEnabled === "boolean" ? body.photoUploadEnabled : undefined;
  if (historyEnabled === undefined && thumbnailsEnabled === undefined && photoUploadEnabled === undefined) {
    return fail(400, "Nothing to change.");
  }

  const columns: string[] = [];
  const values: number[] = [];
  const updated: Record<string, boolean> = {};
  if (historyEnabled !== undefined) {
    columns.push("history_enabled = ?");
    values.push(historyEnabled ? 1 : 0);
    updated.historyEnabled = historyEnabled;
  }
  if (thumbnailsEnabled !== undefined) {
    columns.push("thumbnails_enabled = ?");
    values.push(thumbnailsEnabled ? 1 : 0);
    updated.thumbnailsEnabled = thumbnailsEnabled;
  }
  if (photoUploadEnabled !== undefined) {
    columns.push("photo_upload_enabled = ?");
    values.push(photoUploadEnabled ? 1 : 0);
    updated.photoUploadEnabled = photoUploadEnabled;
  }

  try {
    if (thumbnailsEnabled === false) {
      // Turning them off deletes the ones already kept.
      const [current, , exportResult] = await auth.db.batch([
        auth.db.prepare("SELECT thumbnails_enabled FROM users WHERE id = ?").bind(auth.userId),
        auth.db.prepare(`UPDATE users SET ${columns.join(", ")} WHERE id = ?`).bind(...values, auth.userId),
        auth.db
          .prepare("UPDATE exports SET has_thumbnail = 0 WHERE user_id = ? AND has_thumbnail = 1")
          .bind(auth.userId),
      ]);
      const hadThumbnails =
        (current.results[0] as { thumbnails_enabled: number } | undefined)?.thumbnails_enabled === 1;
      if (hadThumbnails || exportResult.meta.changes > 0) {
        context.locals.cfContext.waitUntil(deleteAllThumbnails(auth.userId).catch(() => undefined));
      }
    } else {
      await auth.db
        .prepare(`UPDATE users SET ${columns.join(", ")} WHERE id = ?`)
        .bind(...values, auth.userId)
        .run();
    }
    return json(updated);
  } catch {
    return unavailable();
  }
};

// Deletes the account, its thumbnails and, through the foreign keys,
// everything else tied to it.
export const DELETE: APIRoute = async (context) => {
  const auth = await requireUser(context);
  if (auth instanceof Response) {
    return auth;
  }
  if ((await limitVisitor("ACCOUNT_LIMIT", context, `account:${auth.userId}`)) > 0) {
    return fail(429, "Too many attempts. Wait a minute and try again.");
  }
  try {
    // Links have no foreign key (removal records outlive the account), so
    // they're erased here. Reported ones are taken down but kept for review.
    const [, erased, closed] = await auth.db.batch([
      auth.db.prepare(releaseShareBytesSql("user_id = ?")).bind(auth.userId),
      auth.db.prepare(ERASE_SHARES_SQL).bind(auth.userId),
      auth.db.prepare(deleteSharesSql("user_id = ?")).bind(auth.userId),
      auth.db.prepare("DELETE FROM users WHERE id = ?").bind(auth.userId),
    ]);
    await deleteAllThumbnails(auth.userId).catch(() => undefined);
    await deleteShareImages([...erased.results, ...closed.results] as ShareImages[]).catch(() => undefined);
    clearSessionCookies(context.cookies, context.url);
    return json({ deleted: true });
  } catch {
    return unavailable();
  }
};

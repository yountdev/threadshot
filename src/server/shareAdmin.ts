// What the owner can do from /admin/shares: review reports and take links
// down. Every action takes rows first and images second, like the deletes.

import { toHex } from "./authCore.ts";
import { LIVE_STATUSES, partCount, preservedKey, shareKey, shareKeys, UNDER_CHILD_SAFETY_SQL, UP_STATUSES } from "./sharesCore.ts";

const DELETE_BATCH = 1000;

interface ShareImages {
  id: string;
  parts?: number;
}

export interface ShareAdminObject {
  httpMetadata?: { contentType?: string };
  checksums?: { md5?: ArrayBuffer };
}

export interface ShareAdminObjectBody extends ShareAdminObject {
  body: BodyInit | null;
}

export interface ShareAdminStore {
  get(key: string): Promise<ShareAdminObjectBody | null>;
  put(
    key: string,
    value: ArrayBuffer,
    options?: { httpMetadata?: { contentType?: string } }
  ): Promise<ShareAdminObject | null>;
  head(key: string): Promise<ShareAdminObject | null>;
  delete(keys: string[]): Promise<void>;
}

const deleteKeys = async (store: ShareAdminStore | null | undefined, keys: string[]) => {
  if (!store || keys.length === 0) {
    return;
  }
  for (let at = 0; at < keys.length; at += DELETE_BATCH) {
    await store.delete(keys.slice(at, at + DELETE_BATCH));
  }
};

const deleteShareImages = async (store: ShareAdminStore | null | undefined, shares: ShareImages[]) => {
  await deleteKeys(
    store,
    shares.flatMap((share) => shareKeys(share.id, share.parts))
  );
};

const ADMIN_ACTIONS = ["restore", "dismiss", "remove", "remove-csam", "block-user", "unblock-user"] as const;
export type AdminAction = (typeof ADMIN_ACTIONS)[number];

export const isAdminAction = (input: unknown): input is AdminAction =>
  typeof input === "string" && (ADMIN_ACTIONS as readonly string[]).includes(input);

const resolveReports = (db: D1Database, id: string, now: number) =>
  db.prepare("UPDATE share_reports SET resolved_at = ? WHERE share_id = ? AND resolved_at IS NULL").bind(now, id);

const resolveManyReports = async (db: D1Database, ids: string[], now: number) => {
  if (ids.length === 0) {
    return;
  }
  await db
    .prepare(
      "UPDATE share_reports SET resolved_at = ? WHERE resolved_at IS NULL AND share_id IN (SELECT value FROM json_each(?))"
    )
    .bind(now, JSON.stringify(ids))
    .run();
};

const blockStatement = (db: D1Database, kind: "user" | "md5", value: string, reason: string, now: number) =>
  db
    .prepare("INSERT OR IGNORE INTO share_blocks (kind, value, created_at, reason) VALUES (?, ?, ?, ?)")
    .bind(kind, value, now, reason);

export const runAdminAction = async (
  db: D1Database,
  id: string,
  action: AdminAction,
  now: number,
  store: ShareAdminStore | null = null
): Promise<{ ok: true; message: string } | { ok: false; status: number; error: string }> => {
  const share = await db
    .prepare("SELECT id, user_id, status, md5, expires_at, parts FROM shares WHERE id = ?")
    .bind(id)
    .first<{ id: string; user_id: string; status: string; md5: string | null; expires_at: number; parts: number }>();
  if (!share) {
    return { ok: false, status: 404, error: "No link with that id." };
  }

  if (action === "restore") {
    const [, restored] = await db.batch([
      resolveReports(db, id, now),
      db
        .prepare(
          `UPDATE shares SET status = 'live', reports = 0, restored_at = ? WHERE id = ? AND status IN ${LIVE_STATUSES} RETURNING id`
        )
        .bind(now, id),
    ]);
    return restored.results.length > 0
      ? { ok: true, message: "Link restored and its reports closed." }
      : { ok: false, status: 409, error: "Only a live or held link can be restored." };
  }

  if (action === "dismiss") {
    await db.batch([resolveReports(db, id, now), db.prepare("UPDATE shares SET reports = 0 WHERE id = ?").bind(id)]);
    return { ok: true, message: "Reports closed." };
  }

  if (action === "remove" || action === "remove-csam") {
    const csam = action === "remove-csam";
    // Material reported to NCMEC must be kept for a year (18 U.S.C. 2258A(h)),
    // somewhere the public can't reach.
    const parts = partCount(share.parts);
    const preservedKeys: string[] = [];
    let didPreserve = false;
    let preserved: boolean;
    let results: D1Result[];
    try {
      // Every image of a split link is blocked, not only the first.
      const md5s = new Set(share.md5 ? [share.md5] : []);
      if (csam && store && (share.status === "live" || share.status === "held")) {
        didPreserve = true;
        for (let part = 1; part <= parts; part++) {
          const object = await store.get(shareKey(id, part));
          if (object) {
            const bytes = await new Response(object.body).arrayBuffer();
            const destKey = preservedKey(id, part);
            const stored = await store.put(destKey, bytes, {
              httpMetadata: { contentType: object.httpMetadata?.contentType ?? "image/png" },
            });
            preservedKeys.push(destKey);
            const md5 = object.checksums?.md5 ?? stored?.checksums?.md5;
            if (md5) {
              md5s.add(toHex(md5));
            }
          }
        }
      }
      if (!didPreserve && store && parts > 1) {
        for (const object of await Promise.all(shareKeys(id, parts).slice(1).map((key) => store.head(key)))) {
          if (object?.checksums?.md5) {
            md5s.add(toHex(object.checksums.md5));
          }
        }
      }
      preserved = preservedKeys.length > 0;
      const reason = csam ? "child-safety" : "rules";
      const statements = [
        resolveReports(db, id, now),
        db
          .prepare(
            `UPDATE shares SET status = 'removed', reports = 0, removed_at = ?, removed_reason = ?,
               preserved = MAX(preserved, ?) WHERE id = ?`
          )
          .bind(now, reason, preserved ? 1 : 0, id),
      ];
      for (const md5 of md5s) {
        if (md5 !== share.md5) {
          statements.push(blockStatement(db, "md5", md5, reason, now));
        }
      }
      if (share.md5) {
        statements.push(blockStatement(db, "md5", share.md5, reason, now));
        // Other links to the very same image go too, unless they need individual child-safety preservation.
        statements.push(
          db
            .prepare(
              `UPDATE shares SET status = 'removed', reports = 0, removed_at = ?, removed_reason = 'same image'
               WHERE md5 = ? AND id <> ? AND status IN ${UP_STATUSES} AND NOT ${UNDER_CHILD_SAFETY_SQL} RETURNING id, parts`
            )
            .bind(now, share.md5, id)
        );
      }
      if (csam) {
        statements.push(blockStatement(db, "user", share.user_id, reason, now));
        statements.push(
          db
            .prepare(
              `UPDATE shares SET status = 'removed', reports = 0, removed_at = ?, removed_reason = 'account blocked'
               WHERE user_id = ? AND id <> ? AND status IN ${UP_STATUSES} AND NOT ${UNDER_CHILD_SAFETY_SQL} RETURNING id, parts`
            )
            .bind(now, share.user_id, id)
        );
      }
      results = await db.batch(statements);
    } catch (error) {
      if (store && preservedKeys.length > 0) {
        for (let at = 0; at < preservedKeys.length; at += DELETE_BATCH) {
          await store.delete(preservedKeys.slice(at, at + DELETE_BATCH)).catch(() => undefined);
        }
      }
      throw error;
    }
    const others = results
      .slice(2)
      .flatMap((result) => result.results as Partial<ShareImages>[])
      .flatMap((row) => (typeof row.id === "string" ? [{ id: row.id, parts: row.parts }] : []));
    await resolveManyReports(
      db,
      others.map((other) => other.id),
      now
    );
    await deleteShareImages(store, [{ id, parts }, ...others]);
    if (!csam) {
      return { ok: true, message: "Removed. The same image can't be shared again." };
    }
    return {
      ok: true,
      message: preserved
        ? "Removed, image preserved, account blocked. Now file a CyberTipline report."
        : "Removed and account blocked, but there was no image left to preserve. Say so in your CyberTipline report.",
    };
  }

  if (action === "block-user") {
    const [, removed] = await db.batch([
      blockStatement(db, "user", share.user_id, "rules", now),
      db
        .prepare(
          `UPDATE shares SET status = 'removed', reports = 0, removed_at = ?, removed_reason = 'account blocked'
           WHERE user_id = ? AND status IN ${UP_STATUSES} AND NOT ${UNDER_CHILD_SAFETY_SQL} RETURNING id, parts`
        )
        .bind(now, share.user_id),
    ]);
    const removedRows = removed.results as ShareImages[];
    const removedIds = removedRows.map((row) => row.id);
    await resolveManyReports(db, removedIds, now);
    await deleteShareImages(store, removedRows);
    return { ok: true, message: `Account blocked; ${removedIds.length} link(s) taken down.` };
  }

  await db.prepare("DELETE FROM share_blocks WHERE kind = 'user' AND value = ?").bind(share.user_id).run();
  return { ok: true, message: "Account can make links again." };
};

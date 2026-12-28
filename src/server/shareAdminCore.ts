// Share moderation logic with no Worker bindings, so the tests can load it.
// Every action takes rows first and images second, like the deletes.

import { toHex } from "./authCore.ts";
import { LIVE_STATUSES, partCount, preservedKey, shareKey, shareKeys, UNDER_CHILD_SAFETY_SQL, UP_STATUSES } from "./sharesCore.ts";

const ADMIN_ACTIONS = ["restore", "dismiss", "remove", "remove-csam", "block-user", "unblock-user"] as const;
export type AdminAction = (typeof ADMIN_ACTIONS)[number];

export type AdminActionResult = { ok: true; message: string } | { ok: false; status: number; error: string };

export interface ShareImages {
  id: string;
  parts?: number;
}

export interface ShareAdminBoundStatement {
  first<Row = Record<string, unknown>>(): Promise<Row | null>;
  run(): Promise<unknown>;
}

export interface ShareAdminPreparedStatement<Statement extends ShareAdminBoundStatement = ShareAdminBoundStatement> {
  bind(...values: unknown[]): Statement;
}

export interface ShareAdminDb<Statement extends ShareAdminBoundStatement = ShareAdminBoundStatement> {
  prepare(query: string): ShareAdminPreparedStatement<Statement>;
  batch(statements: Statement[]): Promise<Array<{ results: unknown[] }>>;
}

export interface ShareAdminObjectBody {
  body: BodyInit | null;
  httpMetadata?: { contentType?: string };
}

export interface ShareAdminObjectHead {
  checksums?: { md5?: ArrayBuffer };
}

export interface ShareAdminStore {
  get(key: string): Promise<ShareAdminObjectBody | null>;
  put(key: string, value: ArrayBuffer, options?: { httpMetadata?: { contentType?: string } }): Promise<unknown>;
  head(key: string): Promise<ShareAdminObjectHead | null>;
  delete(keys: string[]): Promise<void>;
}

export const isAdminAction = (input: unknown): input is AdminAction =>
  typeof input === "string" && (ADMIN_ACTIONS as readonly string[]).includes(input);

const resolveReports = <Statement extends ShareAdminBoundStatement>(
  db: ShareAdminDb<Statement>,
  id: string,
  now: number
) =>
  db.prepare("UPDATE share_reports SET resolved_at = ? WHERE share_id = ? AND resolved_at IS NULL").bind(now, id);

const resolveManyReports = async <Statement extends ShareAdminBoundStatement>(
  db: ShareAdminDb<Statement>,
  ids: string[],
  now: number
) => {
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

const blockStatement = <Statement extends ShareAdminBoundStatement>(
  db: ShareAdminDb<Statement>,
  kind: "user" | "md5",
  value: string,
  reason: string,
  now: number
) =>
  db
    .prepare("INSERT OR IGNORE INTO share_blocks (kind, value, created_at, reason) VALUES (?, ?, ?, ?)")
    .bind(kind, value, now, reason);

const deleteShareImages = async (store: ShareAdminStore | null, shares: ShareImages[]) => {
  const keys = shares.flatMap((share) => shareKeys(share.id, share.parts));
  for (let at = 0; store && at < keys.length; at += 1000) {
    await store.delete(keys.slice(at, at + 1000));
  }
};

export const runAdminAction = async <Statement extends ShareAdminBoundStatement>(
  db: ShareAdminDb<Statement>,
  store: ShareAdminStore | null,
  id: string,
  action: AdminAction,
  now: number
): Promise<AdminActionResult> => {
  const share = await db
    .prepare("SELECT id, user_id, status, md5, expires_at, parts FROM shares WHERE id = ?")
    .bind(id)
    .first<{ id: string; user_id: string; status: string; md5: string | null; expires_at: number; parts: number }>();
  if (!share) {
    return { ok: false, status: 404, error: "No link with that id." };
  }

  if (action === "restore") {
    const restored = await db
      .prepare(
        `UPDATE shares SET status = 'live', reports = 0, restored_at = ?
         WHERE id = ? AND status IN ${LIVE_STATUSES} AND expires_at > ? RETURNING id`
      )
      .bind(now, id, now)
      .first<{ id: string }>();
    if (!restored) {
      return { ok: false, status: 409, error: "Only a live or held link can be restored." };
    }
    await resolveReports(db, id, now).run();
    return { ok: true, message: "Link restored and its reports closed." };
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
    let preserved = false;
    if (csam && store && (share.status === "live" || share.status === "held")) {
      for (let part = 1; part <= parts; part++) {
        const object = await store.get(shareKey(id, part));
        if (object) {
          const bytes = await new Response(object.body).arrayBuffer();
          await store.put(preservedKey(id, part), bytes, {
            httpMetadata: { contentType: object.httpMetadata?.contentType ?? "image/png" },
          });
          preserved = true;
        }
      }
    }
    // Every image of a split link is blocked, not only the first.
    const md5s = new Set(share.md5 ? [share.md5] : []);
    if (store && parts > 1) {
      for (const object of await Promise.all(shareKeys(id, parts).slice(1).map((key) => store.head(key)))) {
        if (object?.checksums?.md5) {
          md5s.add(toHex(object.checksums.md5));
        }
      }
    }
    const reason = csam ? "child-safety" : "rules";
    const statements: Statement[] = [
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
    let results: Array<{ results: unknown[] }>;
    try {
      results = await db.batch(statements);
    } catch (error) {
      if (preserved && store) {
        await store.delete(shareKeys(id, parts, preservedKey)).catch(() => undefined);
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

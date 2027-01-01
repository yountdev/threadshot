// Runtime-free core for child-safety quarantine and admin share moderation
// actions, so both Cloudflare Workers and node --test can execute the exact
// same logic.

import { randomToken, toHex } from "./authCore.ts";
import {
  heldKey,
  LIVE_STATUSES,
  partCount,
  preservedKey,
  releaseShareBytesSql,
  SHARE_MAX_BYTES,
  shareKey,
  shareKeys,
  UNDER_CHILD_SAFETY_SQL,
  UP_STATUSES,
} from "./sharesCore.ts";

export const PRESERVE_CLAIM_TTL_MS = 60_000;

const ADMIN_ACTIONS = ["restore", "dismiss", "remove", "remove-csam", "block-user", "unblock-user"] as const;
export type AdminAction = (typeof ADMIN_ACTIONS)[number];

export const isAdminAction = (input: unknown): input is AdminAction =>
  typeof input === "string" && (ADMIN_ACTIONS as readonly string[]).includes(input);

export interface ShareImageRef {
  id: string;
  parts?: number;
}

export interface ShareStoreObject {
  httpMetadata?: { contentType?: string };
  checksums?: { md5?: ArrayBuffer };
}

export interface ShareStoreObjectBody extends ShareStoreObject {
  body: ReadableStream | ArrayBuffer | Uint8Array<ArrayBuffer>;
}

export interface ShareStore {
  head(key: string): Promise<ShareStoreObject | null>;
  get(key: string): Promise<ShareStoreObjectBody | null>;
  put(
    key: string,
    value: ArrayBuffer,
    options?: { httpMetadata?: { contentType?: string } }
  ): Promise<unknown>;
  delete(keys: string[]): Promise<unknown>;
}

export interface AdminPreparedStatement {
  bind(...values: unknown[]): AdminBoundStatement;
}

export interface AdminBoundStatement {
  first<T = Record<string, unknown>>(): Promise<T | null>;
  run(): Promise<unknown>;
}

export interface AdminDb {
  prepare(query: string): AdminPreparedStatement;
  batch<T = Record<string, unknown>>(
    statements: AdminBoundStatement[]
  ): Promise<{ results: T[]; meta?: { changes?: number } }[]>;
}

const deleteBatchedKeys = async (store: ShareStore | null, keys: string[]) => {
  if (!store || keys.length === 0) {
    return;
  }
  for (let at = 0; at < keys.length; at += 1000) {
    await store.delete(keys.slice(at, at + 1000));
  }
};

export const shouldQuarantineReport = (
  reason: string,
  insertedChanges: number | undefined,
  quarantined: number | undefined
): boolean => reason === "child-safety" && (insertedChanges ?? 0) > 0 && quarantined !== 1;

// Copies all parts of a share from shares/ to held/ so the 32-day R2 lifecycle
// rule on shares/ cannot destroy reported child-safety evidence before review.
// Returns true only when every part is confirmed to exist under held/.
export const quarantineShareImages = async (
  store: ShareStore | null,
  id: string,
  parts: unknown
): Promise<boolean> => {
  if (!store) {
    return false;
  }
  const count = partCount(parts);
  let allHeld = true;
  for (let part = 1; part <= count; part++) {
    const existing = await store.head(heldKey(id, part));
    if (existing) {
      continue;
    }
    const object = await store.get(shareKey(id, part));
    if (!object) {
      allHeld = false;
      continue;
    }
    const bytes = await new Response(object.body).arrayBuffer();
    await store.put(heldKey(id, part), bytes, {
      httpMetadata: { contentType: object.httpMetadata?.contentType ?? "image/png" },
    });
  }
  return allHeld;
};

const deleteHeldImages = (store: ShareStore | null, shares: ShareImageRef[]) =>
  deleteBatchedKeys(
    store,
    shares.flatMap((share) => shareKeys(share.id, share.parts, heldKey))
  );

const deleteShareAndHeldImages = (store: ShareStore | null, shares: ShareImageRef[]) =>
  deleteBatchedKeys(
    store,
    shares.flatMap((share) => [...shareKeys(share.id, share.parts), ...shareKeys(share.id, share.parts, heldKey)])
  );

const resolveReports = (db: AdminDb, id: string, now: number) =>
  db.prepare("UPDATE share_reports SET resolved_at = ? WHERE share_id = ? AND resolved_at IS NULL").bind(now, id);

const resolveManyReports = async (db: AdminDb, ids: string[], now: number) => {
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

const blockStatement = (db: AdminDb, kind: "user" | "md5", value: string, reason: string, now: number) =>
  db
    .prepare("INSERT OR IGNORE INTO share_blocks (kind, value, created_at, reason) VALUES (?, ?, ?, ?)")
    .bind(kind, value, now, reason);

export type AdminActionResult =
  | { ok: true; message: string }
  | {
      ok: false;
      status: number;
      error: string;
      expectedParts?: number;
      copiedParts?: number[];
      missingParts?: number[];
    };

export const runAdminActionCore = async (
  db: AdminDb,
  store: ShareStore | null,
  id: string,
  action: AdminAction,
  now: number
): Promise<AdminActionResult> => {
  const share = await db
    .prepare("SELECT id, user_id, status, md5, expires_at, parts, preserved_prefix FROM shares WHERE id = ?")
    .bind(id)
    .first<{
      id: string;
      user_id: string;
      status: string;
      md5: string | null;
      expires_at: number;
      parts: number;
      preserved_prefix: string | null;
    }>();
  if (!share) {
    return { ok: false, status: 404, error: "No link with that id." };
  }

  const parts = partCount(share.parts);

  if (action === "restore") {
    if (share.status !== "live" && share.status !== "held") {
      // Do not close open reports or clear held/ copies when a restore is
      // rejected, so active child-safety holds remain intact.
      return { ok: false, status: 409, error: "Only a live or held link can be restored." };
    }
    if (share.expires_at <= now) {
      await db.batch([
        resolveReports(db, id, now),
        db
          .prepare(
            `UPDATE share_site_stats
             SET stored_bytes = MAX(0, stored_bytes - (
               SELECT COALESCE(SUM(COALESCE(bytes, ${SHARE_MAX_BYTES} * parts)), 0)
               FROM shares WHERE id = ? AND status IN ${LIVE_STATUSES} AND preserved = 0
             ))
             WHERE id = 1`
          )
          .bind(id),
        db
          .prepare(
            `UPDATE shares SET status = 'expired', reports = 0, quarantined = 0, preserved_prefix = NULL
             WHERE id = ? AND status IN ${LIVE_STATUSES}`
          )
          .bind(id),
      ]);
      await deleteShareAndHeldImages(store, [{ id, parts }]);
      return { ok: false, status: 409, error: "This link has already expired; reports closed and link marked expired." };
    }
    if (!store) {
      return {
        ok: false,
        status: 503,
        error: "Image storage is unavailable; link left held and reports kept open.",
      };
    }
    const missingParts: number[] = [];
    const restoreFromHeld: number[] = [];
    for (let part = 1; part <= parts; part++) {
      const existing = await store.head(shareKey(id, part));
      if (existing) {
        continue;
      }
      const heldObject = await store.head(heldKey(id, part));
      if (heldObject) {
        restoreFromHeld.push(part);
      } else {
        missingParts.push(part);
      }
    }
    if (missingParts.length > 0) {
      return {
        ok: false,
        status: 409,
        error: `Cannot restore: missing image part(s) ${missingParts.join(", ")}. Link left held and reports kept open.`,
        expectedParts: parts,
        missingParts,
      };
    }
    for (const part of restoreFromHeld) {
      const heldObject = await store.get(heldKey(id, part));
      if (!heldObject) {
        return {
          ok: false,
          status: 409,
          error: `Cannot restore: missing image part(s) ${part}. Link left held and reports kept open.`,
          expectedParts: parts,
          missingParts: [part],
        };
      }
      const bytes = await new Response(heldObject.body).arrayBuffer();
      await store.put(shareKey(id, part), bytes, {
        httpMetadata: { contentType: heldObject.httpMetadata?.contentType ?? "image/png" },
      });
    }
    // Only close open reports when the share is actually restorable, so a
    // failed restore never clears open reports or child-safety holds.
    const [, restored] = await db.batch([
      db
        .prepare(
          `UPDATE share_reports SET resolved_at = ?
           WHERE share_id = ? AND resolved_at IS NULL
             AND EXISTS (SELECT 1 FROM shares WHERE id = ? AND status IN ${LIVE_STATUSES} AND expires_at > ?)`
        )
        .bind(now, id, id, now),
      db
        .prepare(
          `UPDATE shares SET status = 'live', reports = 0, restored_at = ?, quarantined = 0, preserved_prefix = NULL
           WHERE id = ? AND status IN ${LIVE_STATUSES} AND expires_at > ? RETURNING id`
        )
        .bind(now, id, now),
    ]);
    if (restored.results.length > 0) {
      await deleteHeldImages(store, [{ id, parts }]);
      return { ok: true, message: "Link restored and its reports closed." };
    }
    return { ok: false, status: 409, error: "Only a live or held link can be restored." };
  }

  if (action === "dismiss") {
    await db.batch([
      resolveReports(db, id, now),
      db.prepare("UPDATE shares SET reports = 0, quarantined = 0, preserved_prefix = NULL WHERE id = ?").bind(id),
    ]);
    await deleteHeldImages(store, [{ id, parts }]);
    return { ok: true, message: "Reports closed." };
  }

  if (action === "remove" || action === "remove-csam") {
    const csam = action === "remove-csam";
    // Material reported to NCMEC must be kept for a year (18 U.S.C. 2258A(h)),
    // somewhere the public can't reach. Read held/ first (protected from the
    // 32-day shares/ lifecycle rule) and fall back to shares/. Each attempt
    // writes under its own claim prefix so a stalled rollback can never delete
    // objects committed by a later attempt after claim expiry.
    let preserved = false;
    let didPreserve = false;
    let claim: string | null = null;
    let previousPreservedPrefix: string | null = share.preserved_prefix ?? null;
    const copiedParts: number[] = [];
    const missingParts: number[] = [];
    const writtenPreservedKeys: string[] = [];
    const md5s = new Set(share.md5 ? [share.md5] : []);

    if (csam && (share.status === "live" || share.status === "held")) {
      if (!store) {
        return {
          ok: false,
          status: 503,
          error: "Image storage is unavailable; link left intact so you can retry preservation.",
        };
      }
      const nextClaim = randomToken(16);
      const claimed = await db
        .prepare(
          `UPDATE shares SET preserve_claim = ?, preserve_claim_at = ?
           WHERE id = ? AND status IN ${LIVE_STATUSES}
             AND (preserve_claim IS NULL OR preserve_claim_at <= ?)
           RETURNING id, preserved_prefix`
        )
        .bind(nextClaim, now, id, now - PRESERVE_CLAIM_TTL_MS)
        .first<{ id: string; preserved_prefix: string | null }>();
      if (!claimed) {
        return {
          ok: false,
          status: 409,
          error: "Another preservation is already in progress for this link. Try again shortly.",
        };
      }
      claim = nextClaim;
      previousPreservedPrefix = claimed.preserved_prefix ?? null;
      didPreserve = true;
    }

    const canRollbackAttempt = async (): Promise<boolean> => {
      if (!claim) {
        return false;
      }
      try {
        const row = await db
          .prepare("SELECT preserved_prefix FROM shares WHERE id = ?")
          .bind(id)
          .first<{ preserved_prefix: string | null }>();
        // Safe to delete this attempt's unique prefix unless D1 committed it.
        return row !== null && row.preserved_prefix !== claim;
      } catch {
        return false;
      }
    };

    const releaseClaim = async (): Promise<boolean> => {
      if (!claim) {
        return false;
      }
      try {
        const released = await db
          .prepare(
            `UPDATE shares SET preserve_claim = NULL, preserve_claim_at = NULL
             WHERE id = ? AND preserve_claim = ? AND status IN ${LIVE_STATUSES} AND preserved = 0
             RETURNING id`
          )
          .bind(id, claim)
          .first<{ id: string }>();
        return Boolean(released);
      } catch {
        return false;
      }
    };

    let results: { results: unknown[] }[];
    let updateResultIndex = -1;
    try {
      if (didPreserve && store && claim) {
        for (let part = 1; part <= parts; part++) {
          const destKey = preservedKey(id, part, claim);
          const object =
            (await store.get(heldKey(id, part))) ??
            (await store.get(shareKey(id, part))) ??
            (previousPreservedPrefix ? await store.get(preservedKey(id, part, previousPreservedPrefix)) : null) ??
            (await store.get(preservedKey(id, part)));
          if (object) {
            const bytes = await new Response(object.body).arrayBuffer();
            const stored = (await store.put(destKey, bytes, {
              httpMetadata: { contentType: object.httpMetadata?.contentType ?? "image/png" },
            })) as ShareStoreObject | null | undefined;
            writtenPreservedKeys.push(destKey);
            const md5Bytes = object.checksums?.md5 ?? stored?.checksums?.md5;
            if (part > 1 && md5Bytes) {
              md5s.add(toHex(md5Bytes));
            }
            copiedParts.push(part);
          } else {
            missingParts.push(part);
          }
        }
        if (copiedParts.length > 0 && missingParts.length > 0) {
          const savedPartial = await db
            .prepare(
              `UPDATE shares SET preserved_prefix = ?, preserve_claim = NULL, preserve_claim_at = NULL
               WHERE id = ? AND preserve_claim = ? AND status IN ${LIVE_STATUSES} AND preserved = 0
               RETURNING id`
            )
            .bind(claim, id, claim)
            .first<{ id: string }>();
          if (!savedPartial) {
            await deleteBatchedKeys(store, writtenPreservedKeys).catch(() => undefined);
            return {
              ok: false,
              status: 409,
              error: "Another preservation already completed or claimed this link.",
            };
          }
          if (previousPreservedPrefix && previousPreservedPrefix !== claim) {
            await deleteBatchedKeys(
              store,
              shareKeys(id, parts, (shareId, part) => preservedKey(shareId, part, previousPreservedPrefix))
            ).catch(() => undefined);
          }
          return {
            ok: false,
            status: 409,
            error: `Preserved ${copiedParts.length} of ${parts} part(s); missing part(s) ${missingParts.join(", ")}. Available copies were kept and the link was left held so you can retry.`,
            expectedParts: parts,
            copiedParts,
            missingParts,
          };
        }
        preserved = copiedParts.length === parts;
      }
      // Every image of a split link is blocked, not only the first.
      if (store && parts > 1 && !didPreserve) {
        for (let part = 2; part <= parts; part++) {
          const object = (await store.head(heldKey(id, part))) ?? (await store.head(shareKey(id, part)));
          if (object?.checksums?.md5) {
            md5s.add(toHex(object.checksums.md5));
          }
        }
      }
      const reason = csam ? "child-safety" : "rules";
      const statements: AdminBoundStatement[] = [resolveReports(db, id, now)];
      if (!preserved) {
        // Non-preserved removals free their tracked bytes immediately; preserved
        // child-safety images stay counted until cleanupShares purges them.
        statements.push(
          db
            .prepare(
              `UPDATE share_site_stats
               SET stored_bytes = MAX(0, stored_bytes - (
                 SELECT COALESCE(SUM(COALESCE(bytes, ${SHARE_MAX_BYTES} * parts)), 0)
                 FROM shares WHERE id = ? AND status IN ${UP_STATUSES} AND preserved = 0
               ))
               WHERE id = 1`
            )
            .bind(id)
        );
      }
      updateResultIndex = statements.length;
      if (claim) {
        statements.push(
          db
            .prepare(
              `UPDATE shares SET status = 'removed', reports = 0, removed_at = ?, removed_reason = ?,
                 preserved = MAX(preserved, ?),
                 preserved_prefix = CASE WHEN ? = 1 THEN ? ELSE preserved_prefix END,
                 quarantined = 0,
                 preserve_claim = NULL, preserve_claim_at = NULL
               WHERE id = ? AND preserve_claim = ? RETURNING id`
            )
            .bind(now, reason, preserved ? 1 : 0, preserved ? 1 : 0, claim, id, claim)
        );
      } else {
        statements.push(
          db
            .prepare(
              `UPDATE shares SET status = 'removed', reports = 0, removed_at = ?, removed_reason = ?,
                 preserved = MAX(preserved, ?), quarantined = 0,
                 preserve_claim = NULL, preserve_claim_at = NULL
               WHERE id = ?`
            )
            .bind(now, reason, preserved ? 1 : 0, id)
        );
      }
      for (const md5 of md5s) {
        if (md5 !== share.md5) {
          statements.push(blockStatement(db, "md5", md5, reason, now));
        }
      }
      if (share.md5) {
        statements.push(blockStatement(db, "md5", share.md5, reason, now));
        // Other links to the very same image go too, unless they need individual child-safety preservation.
        statements.push(
          db.prepare(releaseShareBytesSql("md5 = ? AND id <> ?")).bind(share.md5, id),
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
          db.prepare(releaseShareBytesSql("user_id = ? AND id <> ?")).bind(share.user_id, id),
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
      if (claim) {
        try {
          if (store && writtenPreservedKeys.length > 0 && (await canRollbackAttempt())) {
            await deleteBatchedKeys(store, writtenPreservedKeys).catch(() => undefined);
          }
        } finally {
          await releaseClaim();
        }
      }
      throw error;
    }
    if (claim && results[updateResultIndex]?.results.length === 0) {
      if (store && writtenPreservedKeys.length > 0) {
        await deleteBatchedKeys(store, writtenPreservedKeys).catch(() => undefined);
      }
      return {
        ok: false,
        status: 409,
        error: "Another preservation already completed or claimed this link.",
      };
    }
    const others = results
      .filter((_, index) => index !== updateResultIndex)
      .flatMap((result) => result.results as Partial<ShareImageRef>[])
      .flatMap((row) => (typeof row.id === "string" ? [{ id: row.id, parts: row.parts }] : []));
    await resolveManyReports(
      db,
      others.map((other) => other.id),
      now
    );
    await deleteShareAndHeldImages(store, [{ id, parts }, ...others]);
    if (preserved && previousPreservedPrefix && previousPreservedPrefix !== claim) {
      await deleteBatchedKeys(
        store,
        shareKeys(id, parts, (shareId, part) => preservedKey(shareId, part, previousPreservedPrefix))
      ).catch(() => undefined);
    }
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
    const [, , removed] = await db.batch([
      blockStatement(db, "user", share.user_id, "rules", now),
      db.prepare(releaseShareBytesSql("user_id = ?")).bind(share.user_id),
      db
        .prepare(
          `UPDATE shares SET status = 'removed', reports = 0, removed_at = ?, removed_reason = 'account blocked'
           WHERE user_id = ? AND status IN ${UP_STATUSES} AND NOT ${UNDER_CHILD_SAFETY_SQL} RETURNING id, parts`
        )
        .bind(now, share.user_id),
    ]);
    const removedRows = removed.results as unknown as ShareImageRef[];
    const removedIds = removedRows.map((row) => row.id);
    await resolveManyReports(db, removedIds, now);
    await deleteShareAndHeldImages(store, removedRows);
    return { ok: true, message: `Account blocked; ${removedIds.length} link(s) taken down.` };
  }

  await db.prepare("DELETE FROM share_blocks WHERE kind = 'user' AND value = ?").bind(share.user_id).run();
  return { ok: true, message: "Account can make links again." };
};

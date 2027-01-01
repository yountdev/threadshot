// What the owner can do from /admin/shares: review reports and take links
// down. Every action takes rows first and images second, like the deletes.

import {
  type AdminAction,
  type AdminDb,
  isAdminAction,
  runAdminActionCore,
  type ShareStore,
} from "./shareAdminCore.ts";

export { type AdminAction, isAdminAction, type ShareStore as ShareAdminBucket };

export const runAdminAction = (
  db: D1Database,
  id: string,
  action: AdminAction,
  now: number,
  store: ShareStore | null = null
): Promise<{ ok: true; message: string } | { ok: false; status: number; error: string }> =>
  runAdminActionCore(db as unknown as AdminDb, store, id, action, now);

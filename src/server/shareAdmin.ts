// What the owner can do from /admin/shares: review reports and take links
// down. Every action takes rows first and images second, like the deletes.

import {
  type AdminAction,
  type AdminActionResult,
  type AdminDb,
  isAdminAction,
  runAdminActionCore,
  type ShareStore,
} from "./shareAdminCore.ts";

export { type AdminAction, type AdminActionResult, isAdminAction, type ShareStore as ShareAdminBucket };

export const runAdminAction = (
  db: D1Database,
  id: string,
  action: AdminAction,
  now: number,
  store: ShareStore | null = null
): Promise<AdminActionResult> => runAdminActionCore(db as unknown as AdminDb, store, id, action, now);

// What the owner can do from /admin/shares: review reports and take links
// down. Every action takes rows first and images second, like the deletes.

import { shareStore } from "./shares";
import { type AdminAction, isAdminAction, runAdminActionCore } from "./shareAdminCore";

export { type AdminAction, isAdminAction };

export const runAdminAction = (
  db: D1Database,
  id: string,
  action: AdminAction,
  now: number
): Promise<{ ok: true; message: string } | { ok: false; status: number; error: string }> =>
  runAdminActionCore(db, shareStore(), id, action, now);

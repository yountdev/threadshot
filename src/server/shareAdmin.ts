// What the owner can do from /admin/shares: review reports and take links
// down. Every action takes rows first and images second, like the deletes.

import { shareStore } from "./shares";
import {
  isAdminAction,
  runAdminAction as runAdminActionCore,
  type AdminAction,
  type AdminActionResult,
} from "./shareAdminCore";

export { isAdminAction, type AdminAction, type AdminActionResult };

export const runAdminAction = (
  db: D1Database,
  id: string,
  action: AdminAction,
  now: number
): Promise<AdminActionResult> => runAdminActionCore(db, shareStore(), id, action, now);

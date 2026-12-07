import type { APIRoute } from "astro";

import { nowMs, requireUser, unavailable } from "../../../server/accounts";
import { limitVisitor } from "../../../server/edge";
import { fail, json } from "../../../server/http";
import { createShortcutKey, deleteShortcutKey } from "../../../server/shortcutKeys";

// The key Express Mode in the Siri Shortcut signs in with. Making one
// replaces the last.
export const POST: APIRoute = async (context) => {
  const auth = await requireUser(context);
  if (auth instanceof Response) {
    return auth;
  }
  if ((await limitVisitor("ACCOUNT_LIMIT", context, `shortcut-key:${auth.userId}`)) > 0) {
    return fail(429, "Too many changes at once. Try again in a minute.");
  }
  try {
    const now = nowMs();
    const key = await createShortcutKey(auth.db, auth.userId, now);
    return json({ key, createdAt: now });
  } catch {
    return unavailable();
  }
};

export const DELETE: APIRoute = async (context) => {
  const auth = await requireUser(context);
  if (auth instanceof Response) {
    return auth;
  }
  if ((await limitVisitor("ACCOUNT_LIMIT", context, `shortcut-key:${auth.userId}`)) > 0) {
    return fail(429, "Too many changes at once. Try again in a minute.");
  }
  try {
    await deleteShortcutKey(auth.db, auth.userId);
    return json({ deleted: true });
  } catch {
    return unavailable();
  }
};

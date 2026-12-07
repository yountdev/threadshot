import { randomToken, sha256Hex } from "./authCore";
import { KEY_PREFIX } from "./expressCore";

// A new key replaces the old one, which stops working. Shown once.
export const createShortcutKey = async (db: D1Database, userId: string, now: number) => {
  const key = KEY_PREFIX + randomToken(24);
  await db.batch([
    db.prepare("DELETE FROM shortcut_keys WHERE user_id = ?").bind(userId),
    db
      .prepare("INSERT INTO shortcut_keys (key_hash, user_id, created_at) VALUES (?, ?, ?)")
      .bind(await sha256Hex(key), userId, now),
  ]);
  return key;
};

export const deleteShortcutKey = (db: D1Database, userId: string) =>
  db.prepare("DELETE FROM shortcut_keys WHERE user_id = ?").bind(userId).run();

// The account a key belongs to, or null.
export const shortcutKeyUser = async (db: D1Database, key: string, now: number) => {
  const row = await db
    .prepare("UPDATE shortcut_keys SET last_used_at = ? WHERE key_hash = ? RETURNING user_id")
    .bind(now, await sha256Hex(key))
    .first<{ user_id: string }>();
  return row?.user_id ?? null;
};

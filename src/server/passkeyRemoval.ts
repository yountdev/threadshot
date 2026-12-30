export interface PasskeyRemovalResult {
  meta: { changes: number };
}

export interface PasskeyRemovalStatement {
  run(): Promise<PasskeyRemovalResult>;
}

export interface PasskeyRemovalDb<
  Statement extends PasskeyRemovalStatement = PasskeyRemovalStatement,
> {
  prepare(query: string): {
    bind(...values: unknown[]): Statement;
  };
  batch(statements: Statement[]): Promise<PasskeyRemovalResult[]>;
}

// Deletes the passkey and revokes other sessions and shortcut keys atomically
// in a single D1 batch. The revocation statements run first with the same
// existence and >1 passkey guards so missing-key or last-key races revoke
// nothing, and any failure rolls back the entire batch.
export const removePasskey = async <Statement extends PasskeyRemovalStatement>(
  db: PasskeyRemovalDb<Statement>,
  userId: string,
  passkeyId: string,
  currentSessionHash: string
): Promise<boolean> => {
  const [, , result] = await db.batch([
    db
      .prepare(
        `DELETE FROM sessions WHERE user_id = ? AND id <> ?
         AND EXISTS (SELECT 1 FROM passkeys WHERE id = ? AND user_id = ?)
         AND (SELECT COUNT(*) FROM passkeys WHERE user_id = ?) > 1`
      )
      .bind(userId, currentSessionHash, passkeyId, userId, userId),
    db
      .prepare(
        `DELETE FROM shortcut_keys WHERE user_id = ?
         AND EXISTS (SELECT 1 FROM passkeys WHERE id = ? AND user_id = ?)
         AND (SELECT COUNT(*) FROM passkeys WHERE user_id = ?) > 1`
      )
      .bind(userId, passkeyId, userId, userId),
    db
      .prepare(
        `DELETE FROM passkeys WHERE id = ? AND user_id = ?
         AND (SELECT COUNT(*) FROM passkeys WHERE user_id = ?) > 1`
      )
      .bind(passkeyId, userId, userId),
  ]);
  return Boolean(result?.meta.changes);
};

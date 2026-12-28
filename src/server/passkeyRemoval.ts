export interface PasskeyRemovalStatement {
  run(): Promise<{ meta: { changes: number } }>;
}

export interface PasskeyRemovalDb<
  Statement extends PasskeyRemovalStatement = PasskeyRemovalStatement,
> {
  prepare(query: string): {
    bind(...values: unknown[]): Statement;
  };
  batch(statements: Statement[]): Promise<unknown>;
}

// Deletes the passkey only when the user still has at least one other passkey,
// and revokes other sessions and shortcut keys only after a row is removed.
export const removePasskey = async <Statement extends PasskeyRemovalStatement>(
  db: PasskeyRemovalDb<Statement>,
  userId: string,
  passkeyId: string,
  currentSessionHash: string
): Promise<boolean> => {
  const result = await db
    .prepare(
      `DELETE FROM passkeys WHERE id = ? AND user_id = ?
       AND (SELECT COUNT(*) FROM passkeys WHERE user_id = ?) > 1`
    )
    .bind(passkeyId, userId, userId)
    .run();
  if (!result.meta.changes) {
    return false;
  }
  await db.batch([
    db
      .prepare("DELETE FROM sessions WHERE user_id = ? AND id <> ?")
      .bind(userId, currentSessionHash),
    db.prepare("DELETE FROM shortcut_keys WHERE user_id = ?").bind(userId),
  ]);
  return true;
};

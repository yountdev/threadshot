import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";

import {
  LAST_PASSKEY_MESSAGE,
  passkeyRemovalBlock,
  passkeyRemovalWarning,
} from "../src/lib/passkeyRemoval.ts";
import { removePasskey, type PasskeyRemovalStatement } from "../src/server/passkeyRemoval.ts";

const MIGRATION = ["0001_accounts.sql", "0010_shortcut_keys.sql"]
  .map((name) => readFileSync(new URL(`../migrations/${name}`, import.meta.url), "utf8"))
  .join("\n");

const NOW = Date.UTC(2026, 11, 1, 4, 17);

const setup = () => {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec("PRAGMA foreign_keys = ON;");
  sqlite.exec(MIGRATION);

  sqlite.prepare("INSERT INTO users (id, created_at) VALUES (?, ?)").run("u1", NOW);
  sqlite.prepare("INSERT INTO users (id, created_at) VALUES (?, ?)").run("u2", NOW);

  const addPasskey = (id: string, userId = "u1") => {
    sqlite
      .prepare(
        "INSERT INTO passkeys (id, user_id, public_key, name, created_at) VALUES (?, ?, 'pk', ?, ?)"
      )
      .run(id, userId, id, NOW);
  };
  const addSession = (id: string, userId = "u1") => {
    sqlite
      .prepare("INSERT INTO sessions (id, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)")
      .run(id, userId, NOW, NOW + 60_000);
  };
  const addShortcutKey = (keyHash: string, userId = "u1") => {
    sqlite
      .prepare("INSERT INTO shortcut_keys (key_hash, user_id, created_at) VALUES (?, ?, ?)")
      .run(keyHash, userId, NOW);
  };

  let batchCalls = 0;
  const db = {
    prepare: (sql: string) => ({
      bind: (...values: unknown[]): PasskeyRemovalStatement => ({
        async run() {
          const { changes } = sqlite.prepare(sql).run(...(values as never[]));
          return { meta: { changes: Number(changes) } };
        },
      }),
    }),
    async batch(statements: PasskeyRemovalStatement[]) {
      batchCalls += 1;
      const results = [];
      for (const statement of statements) {
        results.push(await statement.run());
      }
      return results;
    },
  };

  const passkeys = (userId = "u1") =>
    (sqlite.prepare("SELECT id FROM passkeys WHERE user_id = ? ORDER BY id").all(userId) as { id: string }[]).map(
      (row) => row.id
    );
  const sessions = (userId = "u1") =>
    (sqlite.prepare("SELECT id FROM sessions WHERE user_id = ? ORDER BY id").all(userId) as { id: string }[]).map(
      (row) => row.id
    );
  const shortcutKeys = (userId = "u1") =>
    (
      sqlite
        .prepare("SELECT key_hash FROM shortcut_keys WHERE user_id = ? ORDER BY key_hash")
        .all(userId) as { key_hash: string }[]
    ).map((row) => row.key_hash);

  return {
    db,
    addPasskey,
    addSession,
    addShortcutKey,
    passkeys,
    sessions,
    shortcutKeys,
    get batchCalls() {
      return batchCalls;
    },
  };
};

test("the last passkey can't be removed", () => {
  assert.equal(passkeyRemovalBlock(0), LAST_PASSKEY_MESSAGE);
  assert.equal(passkeyRemovalBlock(1), LAST_PASSKEY_MESSAGE);
  assert.equal(passkeyRemovalBlock(2), null);
});

test("the removal warning asks for new recovery codes only when none are left", () => {
  assert.match(passkeyRemovalWarning(0), /no recovery codes left/);
  assert.doesNotMatch(passkeyRemovalWarning(3), /recovery codes/);
});

test("a winning passkey delete revokes other sessions and shortcut keys while keeping the current session", async () => {
  const harness = setup();
  harness.addPasskey("pk-1", "u1");
  harness.addPasskey("pk-2", "u1");
  harness.addPasskey("pk-other", "u2");
  harness.addSession("sess-current", "u1");
  harness.addSession("sess-other", "u1");
  harness.addSession("sess-u2", "u2");
  harness.addShortcutKey("key-u1", "u1");
  harness.addShortcutKey("key-u2", "u2");

  const removed = await removePasskey(harness.db, "u1", "pk-1", "sess-current");
  assert.equal(removed, true);
  assert.equal(harness.batchCalls, 1);
  assert.deepEqual(harness.passkeys("u1"), ["pk-2"]);
  assert.deepEqual(harness.sessions("u1"), ["sess-current"]);
  assert.deepEqual(harness.shortcutKeys("u1"), []);
  assert.deepEqual(harness.passkeys("u2"), ["pk-other"]);
  assert.deepEqual(harness.sessions("u2"), ["sess-u2"]);
  assert.deepEqual(harness.shortcutKeys("u2"), ["key-u2"]);
});

test("a losing concurrent passkey delete preserves other sessions and shortcut keys", async () => {
  const harness = setup();
  harness.addPasskey("pk-1", "u1");
  harness.addPasskey("pk-2", "u1");
  harness.addSession("sess-a", "u1");
  harness.addSession("sess-b", "u1");
  harness.addShortcutKey("key-1", "u1");

  // Request A wins and removes pk-1, leaving only pk-2.
  assert.equal(await removePasskey(harness.db, "u1", "pk-1", "sess-a"), true);
  assert.deepEqual(harness.passkeys("u1"), ["pk-2"]);
  assert.deepEqual(harness.sessions("u1"), ["sess-a"]);
  assert.deepEqual(harness.shortcutKeys("u1"), []);

  // A new session and shortcut key exist before losing concurrent request B reaches its delete.
  harness.addSession("sess-c", "u1");
  harness.addShortcutKey("key-2", "u1");

  const removedByLoser = await removePasskey(harness.db, "u1", "pk-2", "sess-b");
  assert.equal(removedByLoser, false);
  assert.equal(harness.batchCalls, 1);
  assert.deepEqual(harness.passkeys("u1"), ["pk-2"]);
  assert.deepEqual(harness.sessions("u1"), ["sess-a", "sess-c"]);
  assert.deepEqual(harness.shortcutKeys("u1"), ["key-2"]);
});

test("a concurrent duplicate delete of the same passkey skips revocations on the second request", async () => {
  const harness = setup();
  harness.addPasskey("pk-1", "u1");
  harness.addPasskey("pk-2", "u1");
  harness.addPasskey("pk-3", "u1");
  harness.addSession("sess-a", "u1");
  harness.addSession("sess-b", "u1");
  harness.addShortcutKey("key-1", "u1");

  assert.equal(await removePasskey(harness.db, "u1", "pk-1", "sess-a"), true);

  harness.addSession("sess-c", "u1");
  harness.addShortcutKey("key-2", "u1");

  assert.equal(await removePasskey(harness.db, "u1", "pk-1", "sess-b"), false);
  assert.equal(harness.batchCalls, 1);
  assert.deepEqual(harness.passkeys("u1"), ["pk-2", "pk-3"]);
  assert.deepEqual(harness.sessions("u1"), ["sess-a", "sess-c"]);
  assert.deepEqual(harness.shortcutKeys("u1"), ["key-2"]);
});

test("a failure in the revocation batch surfaces an error instead of reporting success", async () => {
  const harness = setup();
  harness.addPasskey("pk-1", "u1");
  harness.addPasskey("pk-2", "u1");
  harness.addSession("sess-a", "u1");
  harness.addSession("sess-b", "u1");

  const failingDb = {
    prepare: harness.db.prepare,
    async batch() {
      throw new Error("D1 unavailable");
    },
  };

  await assert.rejects(
    removePasskey(failingDb, "u1", "pk-1", "sess-a"),
    /D1 unavailable/
  );
  assert.deepEqual(harness.passkeys("u1"), ["pk-2"]);
});

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { DatabaseSync } from "node:sqlite";

import { runAdminAction, type ShareAdminStore } from "../src/server/shareAdmin.ts";
import { preservedKey, SHARE_MAX_PARTS, SHARE_TTL_MS, shareKey } from "../src/server/sharesCore.ts";

const NOW = Date.UTC(2026, 11, 1, 12, 0);
const MIGRATION = ["0007_share_pages.sql", "0012_share_parts.sql"]
  .map((name) => readFileSync(new URL(`../migrations/${name}`, import.meta.url), "utf8"))
  .join("\n");

interface SeedShare {
  id: string;
  user_id?: string;
  status?: string;
  md5?: string | null;
  parts?: number;
  preserved?: number;
}

interface StoredObject {
  bytes: Uint8Array;
  contentType: string;
  md5?: ArrayBuffer;
}

interface SetupOptions {
  failBatch?: Error;
  failGetKey?: string;
  failPutKey?: string;
  failDelete?: Error;
  omitGetChecksums?: boolean;
}

const md5Bytes = (bytes: Uint8Array): ArrayBuffer => {
  const digest = createHash("md5").update(bytes).digest();
  return digest.buffer.slice(digest.byteOffset, digest.byteOffset + digest.byteLength);
};

const md5Hex = (bytes: Uint8Array) => createHash("md5").update(bytes).digest("hex");

const setup = (
  seeds: SeedShare[],
  initialObjects: Record<string, { bytes: Uint8Array; contentType?: string }> = {},
  options: SetupOptions = {}
) => {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec(MIGRATION);
  const insert = sqlite.prepare(
    `INSERT INTO shares (id, user_id, created_at, expires_at, status, platform, source_url, title, alt_text, md5, preserved, parts)
     VALUES (?, ?, ?, ?, ?, 'x', 'https://x.com/a/status/1', 't', 'alt', ?, ?, ?)`
  );
  for (const seed of seeds) {
    insert.run(
      seed.id,
      seed.user_id ?? "u1",
      NOW - 1000,
      NOW + SHARE_TTL_MS,
      seed.status ?? "live",
      seed.md5 ?? null,
      seed.preserved ?? 0,
      seed.parts ?? 1
    );
  }

  interface BoundStatement {
    sql: string;
    values: unknown[];
    first<T>(): Promise<T | null>;
    all<T>(): Promise<{ results: T[] }>;
    run(): Promise<{ results: unknown[] }>;
  }

  const execStatement = (stmt: BoundStatement) => {
    const prepared = sqlite.prepare(stmt.sql);
    if (/\bRETURNING\b/i.test(stmt.sql) || /^\s*SELECT\b/i.test(stmt.sql)) {
      return { results: prepared.all(...(stmt.values as never[])) };
    }
    prepared.run(...(stmt.values as never[]));
    return { results: [] };
  };

  const db = {
    prepare(sql: string) {
      return {
        bind(...values: unknown[]): BoundStatement {
          return {
            sql,
            values,
            async first<T>() {
              const row = sqlite.prepare(sql).get(...(values as never[]));
              return (row as T | undefined) ?? null;
            },
            async all<T>() {
              return { results: sqlite.prepare(sql).all(...(values as never[])) as T[] };
            },
            async run() {
              return execStatement(this);
            },
          };
        },
      };
    },
    async batch(statements: BoundStatement[]) {
      if (options.failBatch) {
        throw options.failBatch;
      }
      sqlite.exec("BEGIN");
      try {
        const results = statements.map((stmt) => execStatement(stmt));
        sqlite.exec("COMMIT");
        return results;
      } catch (error) {
        sqlite.exec("ROLLBACK");
        throw error;
      }
    },
  };

  const objects = new Map<string, StoredObject>();
  for (const [key, entry] of Object.entries(initialObjects)) {
    objects.set(key, {
      bytes: entry.bytes,
      contentType: entry.contentType ?? "image/png",
      md5: md5Bytes(entry.bytes),
    });
  }

  const calls = { get: 0, put: 0, head: 0, delete: 0 };
  const store: ShareAdminStore = {
    async get(key: string) {
      calls.get += 1;
      if (options.failGetKey === key) {
        throw new Error(`get failed for ${key}`);
      }
      const entry = objects.get(key);
      if (!entry) {
        return null;
      }
      return {
        body: new Uint8Array(entry.bytes),
        httpMetadata: { contentType: entry.contentType },
        checksums: options.omitGetChecksums ? {} : { md5: entry.md5 },
      };
    },
    async put(key: string, value: ArrayBuffer, putOptions?: { httpMetadata?: { contentType?: string } }) {
      calls.put += 1;
      if (options.failPutKey === key) {
        throw new Error(`put failed for ${key}`);
      }
      const bytes = new Uint8Array(value.slice(0));
      const md5 = md5Bytes(bytes);
      const contentType = putOptions?.httpMetadata?.contentType ?? "image/png";
      objects.set(key, { bytes, contentType, md5 });
      return {
        httpMetadata: { contentType },
        checksums: { md5 },
      };
    },
    async head(key: string) {
      calls.head += 1;
      const entry = objects.get(key);
      if (!entry) {
        return null;
      }
      return {
        httpMetadata: { contentType: entry.contentType },
        checksums: { md5: entry.md5 },
      };
    },
    async delete(keys: string[]) {
      calls.delete += 1;
      assert.ok(keys.length <= 1000);
      if (options.failDelete) {
        throw options.failDelete;
      }
      for (const key of keys) {
        objects.delete(key);
      }
    },
  };

  const shareRow = (id: string) => {
    const row = sqlite
      .prepare("SELECT status, preserved, removed_reason FROM shares WHERE id = ?")
      .get(id) as { status: string; preserved: number; removed_reason: string | null } | undefined;
    return row ? { ...row } : undefined;
  };

  const blocks = (kind: "user" | "md5") =>
    (
      sqlite
        .prepare("SELECT value FROM share_blocks WHERE kind = ? ORDER BY value")
        .all(kind) as { value: string }[]
    ).map((row) => row.value);

  return { db: db as unknown as D1Database, store, objects, calls, shareRow, blocks };
};

const SHARE_ID = "aaaaaaaa";

const makeMultipartObjects = (id: string, parts: number) => {
  const initialObjects: Record<string, { bytes: Uint8Array; contentType?: string }> = {};
  const hashes: string[] = [];
  for (let part = 1; part <= parts; part++) {
    const bytes = new TextEncoder().encode(`share-${id}-part-${part}`);
    initialObjects[shareKey(id, part)] = { bytes, contentType: "image/png" };
    hashes.push(md5Hex(bytes));
  }
  return { initialObjects, hashes };
};

test("20-part remove-csam skips head calls, stays within 41 R2 calls, blocks all 20 MD5s and user", async () => {
  const { initialObjects, hashes } = makeMultipartObjects(SHARE_ID, SHARE_MAX_PARTS);
  const t = setup(
    [{ id: SHARE_ID, user_id: "u1", status: "live", md5: hashes[0], parts: SHARE_MAX_PARTS }],
    initialObjects
  );

  const result = await runAdminAction(t.db, SHARE_ID, "remove-csam", NOW, t.store);
  assert.deepEqual(result, {
    ok: true,
    message: "Removed, image preserved, account blocked. Now file a CyberTipline report.",
  });

  const totalR2Calls = t.calls.get + t.calls.put + t.calls.head + t.calls.delete;
  assert.equal(t.calls.head, 0);
  assert.equal(t.calls.get, SHARE_MAX_PARTS);
  assert.equal(t.calls.put, SHARE_MAX_PARTS);
  assert.equal(t.calls.delete, 1);
  assert.ok(totalR2Calls <= 41, `expected <= 41 R2 calls, got ${totalR2Calls}`);

  assert.deepEqual(t.shareRow(SHARE_ID), { status: "removed", preserved: 1, removed_reason: "child-safety" });
  assert.deepEqual(t.blocks("user"), ["u1"]);
  assert.deepEqual(t.blocks("md5"), [...hashes].sort());

  for (let part = 1; part <= SHARE_MAX_PARTS; part++) {
    assert.equal(t.objects.has(shareKey(SHARE_ID, part)), false);
    assert.equal(t.objects.has(preservedKey(SHARE_ID, part)), true);
  }
});

test("remove-csam falls back to store.put checksum when store.get omits checksums", async () => {
  const { initialObjects, hashes } = makeMultipartObjects(SHARE_ID, 3);
  const t = setup(
    [{ id: SHARE_ID, user_id: "u1", status: "held", md5: hashes[0], parts: 3 }],
    initialObjects,
    { omitGetChecksums: true }
  );

  const result = await runAdminAction(t.db, SHARE_ID, "remove-csam", NOW, t.store);
  assert.equal(result.ok, true);
  assert.equal(t.calls.head, 0);
  assert.deepEqual(t.blocks("md5"), [...hashes].sort());
});

test("mid-preservation failure rolls back partial preserved/ writes and leaves share live", async () => {
  const { initialObjects, hashes } = makeMultipartObjects(SHARE_ID, 5);
  const t = setup(
    [{ id: SHARE_ID, user_id: "u1", status: "live", md5: hashes[0], parts: 5 }],
    initialObjects,
    { failPutKey: preservedKey(SHARE_ID, 4) }
  );

  await assert.rejects(
    () => runAdminAction(t.db, SHARE_ID, "remove-csam", NOW, t.store),
    /put failed for preserved\/aaaaaaaa\/4/
  );

  const leakedPreserved = [...t.objects.keys()].filter((key) => key.startsWith("preserved/"));
  assert.deepEqual(leakedPreserved, []);
  assert.deepEqual(t.shareRow(SHARE_ID), { status: "live", preserved: 0, removed_reason: null });
  assert.deepEqual(t.blocks("user"), []);
  assert.deepEqual(t.blocks("md5"), []);
});

test("rollback delete failure does not mask the original preservation error", async () => {
  const { initialObjects, hashes } = makeMultipartObjects(SHARE_ID, 4);
  const t = setup(
    [{ id: SHARE_ID, user_id: "u1", status: "live", md5: hashes[0], parts: 4 }],
    initialObjects,
    {
      failGetKey: shareKey(SHARE_ID, 3),
      failDelete: new Error("delete failed"),
    }
  );

  await assert.rejects(
    () => runAdminAction(t.db, SHARE_ID, "remove-csam", NOW, t.store),
    /get failed for shares\/aaaaaaaa\/3/
  );
  assert.equal(t.calls.delete, 1);
  assert.deepEqual(t.shareRow(SHARE_ID), { status: "live", preserved: 0, removed_reason: null });
});

test("db.batch failure rolls back all preserved/ writes", async () => {
  const { initialObjects, hashes } = makeMultipartObjects(SHARE_ID, 4);
  const t = setup(
    [{ id: SHARE_ID, user_id: "u1", status: "live", md5: hashes[0], parts: 4 }],
    initialObjects,
    { failBatch: new Error("d1 batch failed") }
  );

  await assert.rejects(
    () => runAdminAction(t.db, SHARE_ID, "remove-csam", NOW, t.store),
    /d1 batch failed/
  );

  const leakedPreserved = [...t.objects.keys()].filter((key) => key.startsWith("preserved/"));
  assert.deepEqual(leakedPreserved, []);
  assert.deepEqual(t.shareRow(SHARE_ID), { status: "live", preserved: 0, removed_reason: null });
  assert.deepEqual(t.blocks("user"), []);
  assert.deepEqual(t.blocks("md5"), []);
});

test("non-CSAM multi-part remove still collects MD5 hashes via store.head", async () => {
  const { initialObjects, hashes } = makeMultipartObjects(SHARE_ID, 4);
  const t = setup(
    [{ id: SHARE_ID, user_id: "u1", status: "live", md5: hashes[0], parts: 4 }],
    initialObjects
  );

  const result = await runAdminAction(t.db, SHARE_ID, "remove", NOW, t.store);
  assert.deepEqual(result, {
    ok: true,
    message: "Removed. The same image can't be shared again.",
  });

  assert.equal(t.calls.get, 0);
  assert.equal(t.calls.put, 0);
  assert.equal(t.calls.head, 3);
  assert.equal(t.calls.delete, 1);
  assert.deepEqual(t.shareRow(SHARE_ID), { status: "removed", preserved: 0, removed_reason: "rules" });
  assert.deepEqual(t.blocks("user"), []);
  assert.deepEqual(t.blocks("md5"), [...hashes].sort());
  assert.equal(t.objects.size, 0);
});

test("remove-csam with missing R2 objects keeps preserved = 0 and returns missing-image message", async () => {
  const t = setup([{ id: SHARE_ID, user_id: "u1", status: "live", md5: "deadbeef", parts: 2 }], {});

  const result = await runAdminAction(t.db, SHARE_ID, "remove-csam", NOW, t.store);
  assert.deepEqual(result, {
    ok: true,
    message:
      "Removed and account blocked, but there was no image left to preserve. Say so in your CyberTipline report.",
  });
  assert.equal(t.calls.head, 0);
  assert.deepEqual(t.shareRow(SHARE_ID), { status: "removed", preserved: 0, removed_reason: "child-safety" });
  assert.deepEqual(t.blocks("user"), ["u1"]);
  assert.deepEqual(t.blocks("md5"), ["deadbeef"]);
});

test("remove-csam on a non-live/held share skips preservation and still reads part MD5s via head", async () => {
  const { initialObjects, hashes } = makeMultipartObjects(SHARE_ID, 3);
  const t = setup(
    [{ id: SHARE_ID, user_id: "u1", status: "expired", md5: hashes[0], parts: 3 }],
    initialObjects
  );

  const result = await runAdminAction(t.db, SHARE_ID, "remove-csam", NOW, t.store);
  assert.equal(result.ok, true);
  assert.equal(t.calls.get, 0);
  assert.equal(t.calls.put, 0);
  assert.equal(t.calls.head, 2);
  assert.deepEqual(t.shareRow(SHARE_ID), { status: "removed", preserved: 0, removed_reason: "child-safety" });
  assert.deepEqual(t.blocks("md5"), [...hashes].sort());
});

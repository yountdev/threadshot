import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { test } from "node:test";

import {
  type ExportEntry,
  HISTORY_DAILY_CAP,
  HISTORY_KEEP,
  THUMBNAIL_WINDOW_MS,
  thumbnailKey,
} from "../src/server/historyCore.ts";
import {
  type HistoryDb,
  type HistoryStatement,
  recordExportWith,
  saveThumbnailWith,
  type ThumbnailWriteBucket,
} from "../src/server/historyStore.ts";
import {
  deleteAllThumbnailsFromStore,
  deleteThumbnailsFromStore,
  type ThumbnailDeleteBucket,
} from "../src/server/thumbnailsCore.ts";

const MIGRATIONS = new URL("../migrations/", import.meta.url);

const createSqliteDb = () => {
  const db = new DatabaseSync(":memory:");
  db.exec("PRAGMA foreign_keys = ON");
  for (const file of readdirSync(MIGRATIONS).filter((name) => name.endsWith(".sql")).sort()) {
    db.exec(readFileSync(new URL(file, MIGRATIONS), "utf8"));
  }
  return db;
};

// Lightweight D1 test double backed by in-memory node:sqlite.
const d1FromSqlite = (sqlite: DatabaseSync, options?: { onFirst?: (sql: string) => unknown }): HistoryDb => {
  interface BoundStmt extends HistoryStatement {
    _sql: string;
    _binds: SQLInputValue[];
  }
  const makeStmt = (sql: string, binds: SQLInputValue[] = []): BoundStmt => ({
    _sql: sql,
    _binds: binds,
    bind(...values: unknown[]) {
      return makeStmt(sql, values as SQLInputValue[]);
    },
    async run() {
      const info = sqlite.prepare(sql).run(...binds);
      return { meta: { changes: Number(info.changes) } };
    },
    async first<T = unknown>() {
      if (options?.onFirst) {
        const override = options.onFirst(sql);
        if (override !== undefined) {
          return override as T | null;
        }
      }
      const row = sqlite.prepare(sql).get(...binds);
      return (row ?? null) as T | null;
    },
  });

  return {
    prepare: (sql) => makeStmt(sql),
    async batch<T = unknown>(statements: HistoryStatement[]) {
      const results: { results: T[] }[] = [];
      for (const stmt of statements as BoundStmt[]) {
        const prepared = sqlite.prepare(stmt._sql);
        const upper = stmt._sql.trimStart().toUpperCase();
        if (upper.startsWith("SELECT") || stmt._sql.includes("RETURNING")) {
          results.push({ results: prepared.all(...stmt._binds) as T[] });
        } else {
          prepared.run(...stmt._binds);
          results.push({ results: [] });
        }
      }
      return results;
    },
  };
};

// Lightweight R2 test double.
const createR2Double = (options?: {
  pageSize?: number;
  failPut?: Error;
  onPut?: (key: string) => void;
}) => {
  const objects = new Map<string, { bytes: Uint8Array; contentType?: string }>();
  const deleteCalls: string[][] = [];
  const bucket: ThumbnailWriteBucket & ThumbnailDeleteBucket = {
    async put(key, value, putOptions) {
      if (options?.failPut) {
        throw options.failPut;
      }
      objects.set(key, { bytes: value, contentType: putOptions?.httpMetadata?.contentType });
      options?.onPut?.(key);
    },
    async delete(keys) {
      const list = Array.isArray(keys) ? keys : [keys];
      deleteCalls.push(list);
      for (const key of list) {
        objects.delete(key);
      }
    },
    async list({ prefix, cursor, limit }) {
      const sorted = [...objects.keys()]
        .filter((key) => key.startsWith(prefix))
        .filter((key) => cursor === undefined || key > cursor)
        .sort();
      const pageLimit = Math.min(limit, options?.pageSize ?? limit);
      const slice = sorted.slice(0, pageLimit);
      const truncated = sorted.length > pageLimit;
      return {
        objects: slice.map((key) => ({ key })),
        truncated,
        cursor: truncated ? slice.at(-1) : undefined,
      };
    },
  };
  return { bucket, objects, deleteCalls };
};

const sampleEntry = (overrides: Partial<ExportEntry> = {}): ExportEntry => ({
  platform: "bsky",
  sourceUrl: "https://bsky.app/profile/alice.bsky.social/post/3k2a",
  title: "alice: hello bluesky",
  kind: "png",
  settings: null,
  ...overrides,
});

const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);

test("recordExportWith records new exports, merges repeats, and respects history_enabled and daily cap", async () => {
  const sqlite = createSqliteDb();
  sqlite.prepare("INSERT INTO users (id, created_at, history_enabled, thumbnails_enabled) VALUES ('u1', 0, 1, 1)").run();
  sqlite.prepare("INSERT INTO users (id, created_at, history_enabled, thumbnails_enabled) VALUES ('u2', 0, 0, 1)").run();
  const db = d1FromSqlite(sqlite);
  const pending: Promise<unknown>[] = [];
  let seq = 0;

  const first = await recordExportWith(db, "u1", sampleEntry(), (promise) => pending.push(promise), {
    hasThumbnailStore: true,
    deleteThumbnails: async () => {},
    now: () => 1_700_000_000_000,
    random: () => 0.5,
    makeId: () => `exp-${++seq}`,
  });
  assert.deepEqual(first, { recorded: true, id: "exp-1", thumbnail: true });

  // Without thumbnail store, thumbnail is false even when thumbnails_enabled = 1.
  const repeatNoStore = await recordExportWith(
    db,
    "u1",
    sampleEntry({ kind: "mp4" }),
    (promise) => pending.push(promise),
    {
      hasThumbnailStore: false,
      deleteThumbnails: async () => {},
      now: () => 1_700_000_001_000,
      random: () => 0.5,
      makeId: () => `exp-${++seq}`,
    }
  );
  assert.deepEqual(repeatNoStore, { recorded: true, id: "exp-1", thumbnail: false });

  // History disabled records nothing.
  const disabled = await recordExportWith(db, "u2", sampleEntry(), (promise) => pending.push(promise), {
    hasThumbnailStore: true,
    deleteThumbnails: async () => {},
    now: () => 1_700_000_002_000,
    random: () => 0.5,
    makeId: () => `exp-${++seq}`,
  });
  assert.deepEqual(disabled, { recorded: false, id: null, thumbnail: false });

  // Reaching daily cap records nothing.
  sqlite
    .prepare("UPDATE users SET history_saves_day = ?, history_saves = ? WHERE id = 'u1'")
    .run(Math.floor(1_700_000_003_000 / 86_400_000), HISTORY_DAILY_CAP);
  const capped = await recordExportWith(
    db,
    "u1",
    sampleEntry({ sourceUrl: "https://bsky.app/profile/alice.bsky.social/post/other" }),
    (promise) => pending.push(promise),
    {
      hasThumbnailStore: true,
      deleteThumbnails: async () => {},
      now: () => 1_700_000_003_000,
      random: () => 0.5,
      makeId: () => `exp-${++seq}`,
    }
  );
  assert.deepEqual(capped, { recorded: false, id: null, thumbnail: false });
});

test("recordExportWith trims entries past HISTORY_KEEP and schedules R2 thumbnail deletion", async () => {
  const sqlite = createSqliteDb();
  sqlite.prepare("INSERT INTO users (id, created_at, history_enabled, thumbnails_enabled) VALUES ('u1', 0, 1, 1)").run();
  const insert = sqlite.prepare(
    `INSERT INTO exports (id, user_id, created_at, platform, source_url, post_key, title, kind, has_thumbnail)
     VALUES (?, 'u1', ?, 'hn', ?, ?, 'title', 'png', ?)`
  );
  for (let i = 1; i <= HISTORY_KEEP + 1; i++) {
    const url = `https://news.ycombinator.com/item?id=${i}`;
    insert.run(`old-${i}`, i, url, url, i === 1 ? 1 : 0);
  }

  const db = d1FromSqlite(sqlite);
  const pending: Promise<unknown>[] = [];
  const deleted: { userId: string; ids: string[] }[] = [];

  await recordExportWith(
    db,
    "u1",
    sampleEntry({ platform: "hn", sourceUrl: "https://news.ycombinator.com/item?id=99999" }),
    (promise) => pending.push(promise),
    {
      hasThumbnailStore: true,
      deleteThumbnails: async (userId, ids) => {
        deleted.push({ userId, ids });
      },
      now: () => 1_700_000_000_000,
      random: () => 0.01, // triggers trim
      makeId: () => "newest",
    }
  );
  await Promise.all(pending);

  assert.deepEqual(deleted, [{ userId: "u1", ids: ["old-1"] }]);
  const remaining = sqlite.prepare("SELECT COUNT(*) AS n FROM exports WHERE user_id = 'u1'").get() as { n: number };
  assert.equal(remaining.n, HISTORY_KEEP);
});

test("saveThumbnailWith stores JPEG, enforces eligibility, and rolls back on R2 or D1 failure", async () => {
  const sqlite = createSqliteDb();
  const now = 1_700_000_000_000;
  sqlite.prepare("INSERT INTO users (id, created_at, thumbnails_enabled) VALUES ('u1', 0, 1)").run();
  sqlite
    .prepare(
      `INSERT INTO exports (id, user_id, created_at, platform, source_url, post_key, title, kind, has_thumbnail)
       VALUES ('e1', 'u1', ?, 'x', 'https://x.com/a/status/1', 'x:1', 'fresh', 'png', 0),
              ('e-old', 'u1', ?, 'x', 'https://x.com/a/status/2', 'x:2', 'stale', 'png', 0),
              ('e-fail', 'u1', ?, 'x', 'https://x.com/a/status/3', 'x:3', 'fail', 'png', 0),
              ('e-race', 'u1', ?, 'x', 'https://x.com/a/status/4', 'x:4', 'race', 'png', 0),
              ('e-check-err', 'u1', ?, 'x', 'https://x.com/a/status/5', 'x:5', 'err', 'png', 0)`
    )
    .run(now - 1000, now - THUMBNAIL_WINDOW_MS - 1000, now - 1000, now - 1000, now - 1000);

  // 1. Happy path
  const r2 = createR2Double();
  const db = d1FromSqlite(sqlite);
  assert.equal(await saveThumbnailWith(db, r2.bucket, "u1", "e1", JPEG, () => now), true);
  assert.equal(r2.objects.get(thumbnailKey("u1", "e1"))?.contentType, "image/jpeg");
  const e1Flag = sqlite.prepare("SELECT has_thumbnail FROM exports WHERE id = 'e1'").get() as { has_thumbnail: number };
  assert.equal(e1Flag.has_thumbnail, 1);

  // 2. Repeat save on already-saved entry returns false
  assert.equal(await saveThumbnailWith(db, r2.bucket, "u1", "e1", JPEG, () => now), false);

  // 3. Expired entry outside THUMBNAIL_WINDOW_MS returns false
  assert.equal(await saveThumbnailWith(db, r2.bucket, "u1", "e-old", JPEG, () => now), false);

  // 4. R2 put failure rolls back has_thumbnail to 0 and rethrows
  const failingR2 = createR2Double({ failPut: new Error("R2 down") });
  await assert.rejects(
    () => saveThumbnailWith(db, failingR2.bucket, "u1", "e-fail", JPEG, () => now),
    /R2 down/
  );
  const failFlag = sqlite
    .prepare("SELECT has_thumbnail FROM exports WHERE id = 'e-fail'")
    .get() as { has_thumbnail: number };
  assert.equal(failFlag.has_thumbnail, 0);

  // 5. Race with delete during put: post-put check finds no row -> deletes R2 key and returns false
  const raceR2 = createR2Double({
    onPut: () => {
      sqlite.prepare("DELETE FROM exports WHERE id = 'e-race'").run();
    },
  });
  assert.equal(await saveThumbnailWith(db, raceR2.bucket, "u1", "e-race", JPEG, () => now), false);
  assert.equal(raceR2.objects.has(thumbnailKey("u1", "e-race")), false);
  assert.deepEqual(raceR2.deleteCalls, [[thumbnailKey("u1", "e-race")]]);

  // 6. Post-put D1 check throws -> deletes R2 key, rolls back has_thumbnail to 0, and rethrows
  const checkErrR2 = createR2Double();
  const errDb = d1FromSqlite(sqlite, {
    onFirst: () => {
      throw new Error("D1 read failed");
    },
  });
  await assert.rejects(
    () => saveThumbnailWith(errDb, checkErrR2.bucket, "u1", "e-check-err", JPEG, () => now),
    /D1 read failed/
  );
  assert.equal(checkErrR2.objects.has(thumbnailKey("u1", "e-check-err")), false);
  const errFlag = sqlite
    .prepare("SELECT has_thumbnail FROM exports WHERE id = 'e-check-err'")
    .get() as { has_thumbnail: number };
  assert.equal(errFlag.has_thumbnail, 0);
});

test("deleteThumbnailsFromStore and deleteAllThumbnailsFromStore handle null stores, empty lists, and pagination", async () => {
  // Null store is a safe no-op.
  await deleteThumbnailsFromStore(null, "u1", ["a", "b"]);
  await deleteAllThumbnailsFromStore(null, "u1");

  const r2 = createR2Double({ pageSize: 2 });
  for (const id of ["e1", "e2", "e3", "e4", "e5"]) {
    await r2.bucket.put(thumbnailKey("u1", id), JPEG);
  }
  await r2.bucket.put(thumbnailKey("u2", "keep"), JPEG);

  // Empty exportIds does not call delete.
  await deleteThumbnailsFromStore(r2.bucket, "u1", []);
  assert.equal(r2.deleteCalls.length, 0);

  // Deleting specific ids removes only those keys.
  await deleteThumbnailsFromStore(r2.bucket, "u1", ["e1", "e2"]);
  assert.deepEqual(r2.deleteCalls, [[thumbnailKey("u1", "e1"), thumbnailKey("u1", "e2")]]);
  assert.equal(r2.objects.has(thumbnailKey("u1", "e1")), false);
  assert.equal(r2.objects.has(thumbnailKey("u1", "e3")), true);

  // Deleting all thumbnails paginates through remaining u1 keys while leaving u2 intact.
  await deleteAllThumbnailsFromStore(r2.bucket, "u1");
  assert.deepEqual([...r2.objects.keys()], [thumbnailKey("u2", "keep")]);
});

import assert from "node:assert/strict";
import { test } from "node:test";

import {
  cleanupThumbnails,
  CURSOR_KEY,
  GRACE_MS,
  MAX_PAGES,
  PAGE_SIZE,
  parseThumbnailKey,
} from "../src/server/thumbnailCleanup.ts";

const NOW = Date.UTC(2026, 11, 1, 4, 17);
const OLD = new Date(NOW - 2 * GRACE_MS);

interface Row {
  id: string;
  user_id: string;
  has_thumbnail: number;
  created_at: number;
}

const setup = (keys: { key: string; uploaded?: Date }[], rows: Row[]) => {
  const objects = new Map(keys.map(({ key, uploaded }) => [key, uploaded ?? OLD]));
  const calls = { list: 0, query: 0, delete: 0 };
  const bucket = {
    async list(options: { prefix: string; startAfter?: string; limit: number }) {
      calls.list++;
      const sorted = [...objects.keys()]
        .filter((key) => key.startsWith(options.prefix))
        .filter((key) => options.startAfter === undefined || key > options.startAfter)
        .sort();
      const page = sorted.slice(0, options.limit);
      return {
        objects: page.map((key) => ({ key, uploaded: objects.get(key)! })),
        truncated: sorted.length > options.limit,
      };
    },
    async delete(deleted: string[]) {
      calls.delete++;
      assert.ok(deleted.length <= 1000);
      for (const key of deleted) objects.delete(key);
    },
  };
  const db = {
    prepare: () => ({
      bind: (ids: string, since: number) => ({
        async all<T>() {
          calls.query++;
          const wanted = new Set(JSON.parse(ids) as string[]);
          return {
            results: rows.filter(
              (row) => wanted.has(row.id) && (row.has_thumbnail === 1 || row.created_at >= since)
            ) as T[],
          };
        },
      }),
    }),
  };
  const kv = new Map<string, string>();
  const cursor = {
    get: async (key: string) => kv.get(key) ?? null,
    put: async (key: string, value: string) => void kv.set(key, value),
    delete: async (key: string) => void kv.delete(key),
  };
  return { bucket, db, cursor, objects, calls, kv };
};

const row = (id: string, userId: string, hasThumbnail = 1): Row => ({
  id,
  user_id: userId,
  has_thumbnail: hasThumbnail,
  created_at: NOW - 24 * GRACE_MS,
});

test("parses only well-formed thumbnail keys", () => {
  assert.deepEqual(parseThumbnailKey("thumbnails/u1/e-1.jpg"), { userId: "u1", exportId: "e-1" });
  assert.equal(parseThumbnailKey("thumbnails/u1/e1.png"), null);
  assert.equal(parseThumbnailKey("thumbnails/u1/a/e1.jpg"), null);
  assert.equal(parseThumbnailKey("other/u1/e1.jpg"), null);
});

test("deletes keys whose entry is gone or has no thumbnail, keeps the rest", async () => {
  const { bucket, db, cursor, objects } = setup(
    [
      { key: "thumbnails/u1/kept.jpg" },
      { key: "thumbnails/u1/gone.jpg" },
      { key: "thumbnails/u1/cleared.jpg" },
      { key: "thumbnails/u2/kept.jpg" },
      { key: "thumbnails/u1/odd.png" },
    ],
    [row("kept", "u1"), row("cleared", "u1", 0)]
  );
  const result = await cleanupThumbnails(bucket, db, cursor, NOW);
  assert.deepEqual(result, { scanned: 5, deleted: 3, done: true });
  assert.deepEqual([...objects.keys()].sort(), ["thumbnails/u1/kept.jpg", "thumbnails/u1/odd.png"]);
});

test("leaves recent uploads and recently recorded entries alone", async () => {
  const { bucket, db, cursor, objects } = setup(
    [
      { key: "thumbnails/u1/fresh.jpg", uploaded: new Date(NOW - GRACE_MS + 1000) },
      { key: "thumbnails/u1/pending.jpg" },
    ],
    [{ id: "pending", user_id: "u1", has_thumbnail: 0, created_at: NOW - 60_000 }]
  );
  const result = await cleanupThumbnails(bucket, db, cursor, NOW);
  assert.equal(result.deleted, 0);
  assert.equal(objects.size, 2);
});

test("skips the query when nothing is old enough to check", async () => {
  const { bucket, db, cursor, calls } = setup(
    [{ key: "thumbnails/u1/fresh.jpg", uploaded: new Date(NOW) }],
    []
  );
  await cleanupThumbnails(bucket, db, cursor, NOW);
  assert.equal(calls.query, 0);
});

test("caps a run and resumes where it stopped", async () => {
  const total = PAGE_SIZE * MAX_PAGES + 5;
  const keys = Array.from({ length: total }, (_, i) => ({
    key: `thumbnails/u1/e${String(i).padStart(6, "0")}.jpg`,
  }));
  const { bucket, db, cursor, objects, calls, kv } = setup(keys, []);

  const first = await cleanupThumbnails(bucket, db, cursor, NOW);
  assert.deepEqual(first, { scanned: PAGE_SIZE * MAX_PAGES, deleted: PAGE_SIZE * MAX_PAGES, done: false });
  assert.equal(calls.list, MAX_PAGES);
  assert.ok(calls.list + calls.query + calls.delete + 2 < 50);
  assert.equal(kv.get(CURSOR_KEY), keys[PAGE_SIZE * MAX_PAGES - 1].key);
  assert.equal(objects.size, 5);

  const second = await cleanupThumbnails(bucket, db, cursor, NOW);
  assert.deepEqual(second, { scanned: 5, deleted: 5, done: true });
  assert.equal(kv.has(CURSOR_KEY), false);
  assert.equal(objects.size, 0);
});

test("works without a cursor store", async () => {
  const { bucket, db } = setup([{ key: "thumbnails/u1/gone.jpg" }], []);
  const result = await cleanupThumbnails(bucket, db, null, NOW);
  assert.deepEqual(result, { scanned: 1, deleted: 1, done: true });
});

test("single-night sweep without a saved cursor skips unnecessary cursor deletes", async () => {
  const { bucket, db } = setup([{ key: "thumbnails/u1/gone.jpg" }], []);
  let writes = 0;
  let deletes = 0;
  const cursor = {
    get: async () => null,
    put: async () => {
      writes++;
    },
    delete: async () => {
      deletes++;
    },
  };
  const result = await cleanupThumbnails(bucket, db, cursor, NOW);
  assert.deepEqual(result, { scanned: 1, deleted: 1, done: true });
  assert.equal(writes, 0);
  assert.equal(deletes, 0);
});

test("cursor read, write, and delete errors are logged without aborting thumbnail cleanup", async () => {
  const total = PAGE_SIZE * MAX_PAGES + 1;
  const keys = Array.from({ length: total }, (_, i) => ({
    key: `thumbnails/u1/e${String(i).padStart(6, "0")}.jpg`,
  }));
  const { bucket, db } = setup(keys, []);
  const failingPutCursor = {
    get: async () => null,
    put: async () => {
      throw new Error("KV write limit exceeded");
    },
    delete: async () => {
      throw new Error("KV delete limit exceeded");
    },
  };
  const first = await cleanupThumbnails(bucket, db, failingPutCursor, NOW);
  assert.deepEqual(first, { scanned: PAGE_SIZE * MAX_PAGES, deleted: PAGE_SIZE * MAX_PAGES, done: false });

  const failingDeleteCursor = {
    get: async () => "thumbnails/u1/e000000.jpg",
    put: async () => {
      throw new Error("KV write limit exceeded");
    },
    delete: async () => {
      throw new Error("KV delete limit exceeded");
    },
  };
  const second = await cleanupThumbnails(bucket, db, failingDeleteCursor, NOW);
  assert.deepEqual(second, { scanned: 1, deleted: 1, done: true });
});

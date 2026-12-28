import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";

import { EXPRESS_QUOTA, type QuotaDb, type QuotaStatement } from "../src/server/exportQuota.ts";
import { runExpressWithQuota } from "../src/server/expressCore.ts";
import {
  decodeBase64Chunked,
  decodeDataUrl,
  MAX_RENDER_PNG_BYTES,
  PNG_DATA_PREFIX,
  RenderError,
} from "../src/server/expressRender.ts";

const MIGRATION = readFileSync(new URL("../migrations/0014_daily_quotas.sql", import.meta.url), "utf8");

interface BoundOp {
  sql: string;
  values: unknown[];
}

const createQuotaDb = () => {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec(MIGRATION);

  const makeStmt = (sql: string, values: unknown[] = []): QuotaStatement & { _op: BoundOp } => ({
    _op: { sql, values },
    bind(...next: unknown[]) {
      return makeStmt(sql, next);
    },
    async all<T>() {
      return { results: sqlite.prepare(sql).all(...(values as never[])) as T[] };
    },
  });

  const db: QuotaDb = {
    prepare: (sql: string) => makeStmt(sql),
    async batch(statements: QuotaStatement[]) {
      sqlite.exec("BEGIN");
      try {
        const out = statements.map((stmt) => {
          const { sql, values } = (stmt as QuotaStatement & { _op: BoundOp })._op;
          return { results: sqlite.prepare(sql).all(...(values as never[])) };
        });
        sqlite.exec("COMMIT");
        return out;
      } catch (error) {
        sqlite.exec("ROLLBACK");
        throw error;
      }
    },
  };

  const rows = () =>
    sqlite
      .prepare("SELECT prefix, day, bucket_type, bucket_id, count FROM daily_quotas ORDER BY bucket_type")
      .all() as { prefix: string; day: string; bucket_type: string; bucket_id: string; count: number }[];

  const setCount = (prefix: string, day: string, bucketType: string, bucketId: string, count: number) => {
    sqlite
      .prepare(
        `INSERT INTO daily_quotas (prefix, day, bucket_type, bucket_id, count)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT (prefix, day, bucket_type, bucket_id) DO UPDATE SET count = excluded.count`
      )
      .run(prefix, day, bucketType, bucketId, count);
  };

  return { db, rows, setCount };
};

test("decodeDataUrl decodes base64 payloads and matches chunked fallback", () => {
  const sample = new Uint8Array(120_000);
  for (let i = 0; i < sample.length; i++) {
    sample[i] = (i * 31) & 0xff;
  }
  const encoded = Buffer.from(sample).toString("base64");
  const decoded = decodeDataUrl(`${PNG_DATA_PREFIX}${encoded}`, PNG_DATA_PREFIX, MAX_RENDER_PNG_BYTES);
  const fallback = decodeBase64Chunked(encoded);
  assert.ok(decoded);
  assert.deepEqual(decoded, sample);
  assert.deepEqual(fallback, sample);
});

test("decodeDataUrl uses Uint8Array.fromBase64 when available and falls back when absent", () => {
  const sample = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3, 4]);
  const encoded = Buffer.from(sample).toString("base64");
  const dataUrl = `${PNG_DATA_PREFIX}${encoded}`;

  const ctor = Uint8Array as typeof Uint8Array & {
    fromBase64?: (value: string) => Uint8Array<ArrayBuffer>;
  };
  const original = ctor.fromBase64;
  try {
    let called = false;
    ctor.fromBase64 = (value: string) => {
      called = true;
      return new Uint8Array(Buffer.from(value, "base64"));
    };
    const nativeResult = decodeDataUrl(dataUrl, PNG_DATA_PREFIX, MAX_RENDER_PNG_BYTES);
    assert.equal(called, true);
    assert.deepEqual(nativeResult, sample);

    ctor.fromBase64 = undefined;
    const fallbackResult = decodeDataUrl(dataUrl, PNG_DATA_PREFIX, MAX_RENDER_PNG_BYTES);
    assert.deepEqual(fallbackResult, sample);
  } finally {
    ctor.fromBase64 = original;
  }
});

test("decodeDataUrl enforces MAX_RENDER_PNG_BYTES and rejects invalid data URLs", () => {
  const small = Buffer.from(new Uint8Array(16)).toString("base64");
  assert.equal(decodeDataUrl(`${PNG_DATA_PREFIX}${small}`, PNG_DATA_PREFIX, 15), null);
  assert.ok(decodeDataUrl(`${PNG_DATA_PREFIX}${small}`, PNG_DATA_PREFIX, 16));
  assert.equal(decodeDataUrl("data:image/jpeg;base64,AAAA", PNG_DATA_PREFIX, MAX_RENDER_PNG_BYTES), null);
  assert.equal(decodeDataUrl(`${PNG_DATA_PREFIX}!!!invalid!!!`, PNG_DATA_PREFIX, MAX_RENDER_PNG_BYTES), null);
  assert.equal(decodeDataUrl(`${PNG_DATA_PREFIX}`, PNG_DATA_PREFIX, MAX_RENDER_PNG_BYTES), null);

  // Exceeding 15 MiB encoded length is rejected before decoding.
  const overLimit = `${PNG_DATA_PREFIX}${"A".repeat(Math.ceil((MAX_RENDER_PNG_BYTES * 4) / 3) + 8)}`;
  assert.equal(decodeDataUrl(overLimit, PNG_DATA_PREFIX, MAX_RENDER_PNG_BYTES), null);
});

test("runExpressWithQuota does not spend quota when render fails", async () => {
  const { db, rows } = createQuotaDb();
  const now = new Date("2026-11-30T12:00:00Z");
  const outcome = await runExpressWithQuota({
    db,
    userId: "user-1",
    clientIp: "203.0.113.10",
    now,
    render: async () => {
      throw new RenderError("The post took too long to load. Try again.");
    },
  });
  assert.equal(outcome.status, "render-error");
  assert.equal(rows().length, 0);
});

test("runExpressWithQuota spends quota only after render succeeds", async () => {
  const { db, rows } = createQuotaDb();
  const now = new Date("2026-11-30T12:00:00Z");
  let rowsDuringRender = -1;
  const outcome = await runExpressWithQuota({
    db,
    userId: "user-1",
    clientIp: "203.0.113.10",
    now,
    render: async () => {
      rowsDuringRender = rows().length;
      return { bytes: new Uint8Array([1, 2, 3]), name: "out.png" };
    },
  });
  assert.equal(rowsDuringRender, 0);
  assert.equal(outcome.status, "ok");
  const after = rows();
  assert.equal(after.length, 3);
  assert.deepEqual(
    after.map((row) => [row.prefix, row.day, row.bucket_type, row.count]),
    [
      ["express", "2026-11-30", "account", 1],
      ["express", "2026-11-30", "site", 1],
      ["express", "2026-11-30", "visitor", 1],
    ]
  );
});

test("runExpressWithQuota omits visitor bucket when clientIp is null", async () => {
  const { db, rows } = createQuotaDb();
  const now = new Date("2026-11-30T12:00:00Z");
  const outcome = await runExpressWithQuota({
    db,
    userId: "user-1",
    clientIp: null,
    now,
    render: async () => ({ bytes: new Uint8Array([1, 2, 3]), name: "out.png" }),
  });
  assert.equal(outcome.status, "ok");
  assert.deepEqual(
    rows().map((row) => [row.bucket_type, row.count]),
    [
      ["account", 1],
      ["site", 1],
    ]
  );
});

test("runExpressWithQuota rejects exhausted accounts before rendering", async () => {
  const { db, setCount } = createQuotaDb();
  const now = new Date("2026-11-30T12:00:00Z");
  setCount("express", "2026-11-30", "account", "user-1", EXPRESS_QUOTA.account);
  let rendered = false;
  const outcome = await runExpressWithQuota({
    db,
    userId: "user-1",
    clientIp: "203.0.113.10",
    now,
    render: async () => {
      rendered = true;
      return "should-not-run";
    },
  });
  assert.equal(rendered, false);
  assert.equal(outcome.status, "quota");
  if (outcome.status === "quota") {
    assert.equal(outcome.quota.reason, "account");
  }
});

import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import type { APIContext } from "astro";

import { DAY_MS } from "../../src/lib/time.ts";
import { HOST_SESSION_COOKIE, SESSION_COOKIE, SESSION_DAYS, sha256Hex } from "../../src/server/authCore.ts";
import { SHARE_TTL_MS } from "../../src/server/sharesCore.ts";

const MIGRATIONS_DIR = new URL("../../migrations/", import.meta.url);

const MIGRATION_SQL = readdirSync(MIGRATIONS_DIR)
  .filter((name) => name.endsWith(".sql"))
  .sort()
  .map((name) => readFileSync(new URL(name, MIGRATIONS_DIR), "utf8"))
  .join("\n");

const RETURNS_ROWS = /^\s*(SELECT|WITH|PRAGMA)\b|\bRETURNING\b/i;

export interface TestDb extends D1Database {
  sqlite: DatabaseSync;
  close(): void;
}

export const createTestDb = (): TestDb => {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec("PRAGMA foreign_keys = ON;");
  sqlite.exec(MIGRATION_SQL);

  const executeStatement = <T = Record<string, unknown>>(sql: string, values: unknown[]): D1Result<T> => {
    const stmt = sqlite.prepare(sql);
    const params = values as never[];
    if (RETURNS_ROWS.test(sql)) {
      const results = (stmt.all(...params) as Record<string, unknown>[]).map((row) => ({ ...row }) as T);
      const changesRow = sqlite.prepare("SELECT changes() AS changes").get() as { changes: number } | undefined;
      return {
        results,
        success: true,
        meta: { changes: Number(changesRow?.changes ?? 0) },
      };
    }
    const info = stmt.run(...params);
    return {
      results: [],
      success: true,
      meta: { changes: Number(info.changes ?? 0) },
    };
  };

  interface InternalPrepared extends D1PreparedStatement {
    _sql: string;
    _values: unknown[];
  }

  const makeStatement = (sql: string, values: unknown[] = []): InternalPrepared => ({
    _sql: sql,
    _values: values,
    bind(...nextValues: unknown[]) {
      return makeStatement(sql, nextValues);
    },
    async first<T = Record<string, unknown>>() {
      const result = executeStatement<T>(sql, values);
      return result.results[0] ?? null;
    },
    async all<T = Record<string, unknown>>() {
      return executeStatement<T>(sql, values);
    },
    async run() {
      return executeStatement(sql, values);
    },
  });

  return {
    sqlite,
    prepare(query: string) {
      return makeStatement(query);
    },
    async batch<T = unknown>(statements: D1PreparedStatement[]) {
      sqlite.exec("BEGIN");
      try {
        const out: D1Result<T>[] = [];
        for (const statement of statements) {
          const internal = statement as InternalPrepared;
          out.push(executeStatement<T>(internal._sql, internal._values));
        }
        sqlite.exec("COMMIT");
        return out;
      } catch (error) {
        sqlite.exec("ROLLBACK");
        throw error;
      }
    },
    close() {
      sqlite.close();
    },
  };
};

interface StoredR2Entry {
  bytes: Uint8Array;
  uploaded: Date;
  httpMetadata?: { contentType?: string };
  md5: ArrayBuffer;
  etag: string;
}

const toBytes = async (
  value: ArrayBuffer | ArrayBufferView | string | ReadableStream
): Promise<Uint8Array> => {
  if (typeof value === "string") {
    return new TextEncoder().encode(value);
  }
  if (value instanceof ArrayBuffer) {
    return new Uint8Array(value.slice(0));
  }
  if (ArrayBuffer.isView(value)) {
    return new Uint8Array(value.buffer.slice(value.byteOffset, value.byteOffset + value.byteLength));
  }
  const buffer = await new Response(value).arrayBuffer();
  return new Uint8Array(buffer);
};

const streamFromBytes = (bytes: Uint8Array) =>
  new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(bytes.slice());
      controller.close();
    },
  });

export interface FakeR2Bucket extends R2Bucket {
  objects: Map<string, StoredR2Entry>;
  seed(key: string, bytes: Uint8Array, options?: { uploaded?: Date; contentType?: string }): void;
}

export const createFakeR2 = (): FakeR2Bucket => {
  const objects = new Map<string, StoredR2Entry>();

  const makeEntry = (bytes: Uint8Array, options?: { uploaded?: Date; contentType?: string }): StoredR2Entry => {
    const digest = createHash("md5").update(bytes).digest();
    const md5 = digest.buffer.slice(digest.byteOffset, digest.byteOffset + digest.byteLength);
    return {
      bytes: bytes.slice(),
      uploaded: options?.uploaded ?? new Date(),
      httpMetadata: options?.contentType ? { contentType: options.contentType } : undefined,
      md5,
      etag: digest.toString("hex"),
    };
  };

  const toMetadata = (key: string, entry: StoredR2Entry): R2Object => ({
    key,
    uploaded: entry.uploaded,
    size: entry.bytes.byteLength,
    httpEtag: `"${entry.etag}"`,
    checksums: { md5: entry.md5 },
    httpMetadata: entry.httpMetadata,
  });

  return {
    objects,
    seed(key, bytes, options) {
      objects.set(key, makeEntry(bytes, options));
    },
    async get(key) {
      const entry = objects.get(key);
      if (!entry) {
        return null;
      }
      return {
        ...toMetadata(key, entry),
        body: streamFromBytes(entry.bytes),
      };
    },
    async head(key) {
      const entry = objects.get(key);
      return entry ? toMetadata(key, entry) : null;
    },
    async put(key, value, options) {
      const bytes = await toBytes(value);
      const entry = makeEntry(bytes, { contentType: options?.httpMetadata?.contentType });
      objects.set(key, entry);
      return toMetadata(key, entry);
    },
    async delete(keys) {
      const list = Array.isArray(keys) ? keys : [keys];
      for (const key of list) {
        objects.delete(key);
      }
    },
    async list(options = {}) {
      const prefix = options.prefix ?? "";
      const limit = options.limit ?? 1000;
      const after = options.cursor ?? options.startAfter;
      const matching = [...objects.keys()]
        .filter((key) => key.startsWith(prefix))
        .filter((key) => after === undefined || key > after)
        .sort();
      const page = matching.slice(0, limit);
      const truncated = matching.length > limit;
      return {
        objects: page.map((key) => toMetadata(key, objects.get(key)!)),
        truncated,
        cursor: truncated ? page.at(-1) : undefined,
      };
    },
  };
};

export interface FakeKvNamespace {
  store: Map<string, string>;
  get(key: string): Promise<string | null>;
  put(key: string, value: string, options?: { expirationTtl?: number }): Promise<void>;
  delete(key: string): Promise<void>;
}

export const createFakeKv = (): FakeKvNamespace => {
  const store = new Map<string, string>();
  return {
    store,
    async get(key: string) {
      return store.get(key) ?? null;
    },
    async put(key: string, value: string) {
      store.set(key, value);
    },
    async delete(key: string) {
      store.delete(key);
    },
  };
};

export interface FakeRateLimit extends RateLimit {
  calls: string[];
}

export const createFakeRateLimit = (
  options: { allow?: boolean; failAfter?: number; error?: Error } = {}
): FakeRateLimit => {
  const calls: string[] = [];
  return {
    calls,
    async limit({ key }: { key: string }) {
      calls.push(key);
      if (options.error) {
        throw options.error;
      }
      if (options.failAfter !== undefined) {
        return { success: calls.length <= options.failAfter };
      }
      return { success: options.allow ?? true };
    },
  };
};

export interface TestApiContextOptions {
  url?: string;
  method?: string;
  headers?: HeadersInit;
  body?: BodyInit | null;
  json?: unknown;
  params?: Record<string, string | undefined>;
  cookies?: Record<string, string>;
  clientAddress?: string | (() => string);
  sameOrigin?: boolean;
}

export interface TestApiContextResult {
  context: APIContext;
  cookies: Map<string, string>;
  deletedCookies: string[];
  waitUntilPromises: Promise<unknown>[];
  flushWaitUntil(): Promise<void>;
}

export const createApiContext = (options: TestApiContextOptions = {}): TestApiContextResult => {
  const url = new URL(options.url ?? "https://threadshot.app/api/test");
  const method = options.method ?? "GET";
  const headers = new Headers(options.headers);
  if (options.sameOrigin !== false) {
    if (!headers.has("origin") && method !== "GET") {
      headers.set("origin", url.origin);
    }
    if (!headers.has("sec-fetch-site")) {
      headers.set("sec-fetch-site", "same-origin");
    }
  }

  let body: BodyInit | null | undefined = options.body;
  if (options.json !== undefined) {
    body = JSON.stringify(options.json);
    if (!headers.has("content-type")) {
      headers.set("content-type", "application/json");
    }
  }

  const init: RequestInit & { duplex?: "half" } = { method, headers };
  if (body !== undefined && body !== null && method !== "GET" && method !== "HEAD") {
    init.body = body;
    if (body instanceof ReadableStream) {
      init.duplex = "half";
    }
  }
  const request = new Request(url, init);

  const cookieJar = new Map<string, string>(Object.entries(options.cookies ?? {}));
  const deletedCookies: string[] = [];
  const cookies = {
    get(name: string) {
      const value = cookieJar.get(name);
      return value === undefined ? undefined : { value };
    },
    has(name: string) {
      return cookieJar.has(name);
    },
    set(name: string, value: string) {
      cookieJar.set(name, value);
    },
    delete(name: string) {
      cookieJar.delete(name);
      deletedCookies.push(name);
    },
  };

  const waitUntilPromises: Promise<unknown>[] = [];
  const cfContext: ExecutionContext = {
    waitUntil(promise: Promise<unknown>) {
      waitUntilPromises.push(promise);
    },
    passThroughOnException() {},
  };

  const context: Record<string, unknown> = {
    request,
    url,
    params: options.params ?? {},
    cookies,
    locals: { cfContext },
  };
  Object.defineProperty(context, "clientAddress", {
    enumerable: true,
    get() {
      if (typeof options.clientAddress === "function") {
        return options.clientAddress();
      }
      return options.clientAddress ?? "203.0.113.10";
    },
  });

  return {
    context: context as unknown as APIContext,
    cookies: cookieJar,
    deletedCookies,
    waitUntilPromises,
    async flushWaitUntil() {
      await Promise.all(waitUntilPromises);
    },
  };
};

export const seedUser = async (
  db: D1Database,
  userId: string,
  options: {
    now?: number;
    historyEnabled?: boolean;
    thumbnailsEnabled?: boolean;
    photoUploadEnabled?: boolean;
  } = {}
) => {
  const now = options.now ?? Date.now();
  await db
    .prepare(
      `INSERT INTO users (id, created_at, history_enabled, thumbnails_enabled, photo_upload_enabled)
       VALUES (?, ?, ?, ?, ?)`
    )
    .bind(
      userId,
      now,
      options.historyEnabled === false ? 0 : 1,
      options.thumbnailsEnabled === true ? 1 : 0,
      options.photoUploadEnabled === true ? 1 : 0
    )
    .run();
};

export const seedSession = async (
  db: D1Database,
  userId: string,
  token = `session-${userId}`,
  options: { now?: number; expiresAt?: number; https?: boolean } = {}
) => {
  const now = options.now ?? Date.now();
  const expiresAt = options.expiresAt ?? now + SESSION_DAYS * DAY_MS;
  await db
    .prepare("INSERT INTO sessions (id, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)")
    .bind(await sha256Hex(token), userId, now, expiresAt)
    .run();
  const cookieName = options.https === false ? SESSION_COOKIE : HOST_SESSION_COOKIE;
  return { token, cookies: { [cookieName]: token } };
};

export const seedExport = async (
  db: D1Database,
  userId: string,
  exportId: string,
  options: { now?: number; hasThumbnail?: boolean } = {}
) => {
  const now = options.now ?? Date.now();
  await db
    .prepare(
      `INSERT INTO exports (id, user_id, created_at, platform, source_url, post_key, title, kind, has_thumbnail)
       VALUES (?, ?, ?, 'x', 'https://x.com/user/status/1', 'x:1', 'Sample post', 'png', ?)`
    )
    .bind(exportId, userId, now, options.hasThumbnail ? 1 : 0)
    .run();
};

export const seedShare = async (
  db: D1Database,
  userId: string,
  shareId: string,
  options: {
    now?: number;
    status?: string;
    parts?: number;
    md5?: string | null;
    expiresAt?: number;
  } = {}
) => {
  const now = options.now ?? Date.now();
  await db
    .prepare(
      `INSERT INTO shares (id, user_id, created_at, expires_at, status, platform, source_url, title, alt_text, md5, parts)
       VALUES (?, ?, ?, ?, ?, 'x', 'https://x.com/user/status/1', 'Sample share', 'Alt text', ?, ?)`
    )
    .bind(
      shareId,
      userId,
      now,
      options.expiresAt ?? now + SHARE_TTL_MS,
      options.status ?? "live",
      options.md5 ?? null,
      options.parts ?? 1
    )
    .run();
};

export const validJpegBytes = (size = 128) => {
  const out = new Uint8Array(Math.max(4, size));
  out[0] = 0xff;
  out[1] = 0xd8;
  out[2] = 0xff;
  out[3] = 0xe0;
  return out;
};

export const validPngBytes = (width = 200, height = 120) => {
  const out = new Uint8Array(33);
  out.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
  const view = new DataView(out.buffer);
  view.setUint32(8, 13, false);
  out.set([0x49, 0x48, 0x44, 0x52], 12); // IHDR
  view.setUint32(16, width, false);
  view.setUint32(20, height, false);
  return out;
};

export const streamingBytes = (totalBytes: number, chunkSize = 16 * 1024) => {
  let sent = 0;
  return new ReadableStream<Uint8Array>({
    pull(controller) {
      if (sent >= totalBytes) {
        controller.close();
        return;
      }
      const next = Math.min(chunkSize, totalBytes - sent);
      sent += next;
      controller.enqueue(new Uint8Array(next).fill(0x61));
    },
  });
};

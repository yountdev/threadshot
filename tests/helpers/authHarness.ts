import { readFileSync } from "node:fs";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";

import type { AuthContext } from "../../src/server/accounts.ts";

// 0002_export_history.sql is included because 0003_thumbnails.sql alters both
// users and exports.
const AUTH_MIGRATIONS = [
  "0001_accounts.sql",
  "0002_export_history.sql",
  "0003_thumbnails.sql",
  "0010_shortcut_keys.sql",
]
  .map((name) => readFileSync(new URL(`../../migrations/${name}`, import.meta.url), "utf8"))
  .join("\n");

interface BoundStatement {
  sql: string;
  values: SQLInputValue[];
  executeSync: () => { results: unknown[]; success: true; meta: { changes: number } };
  first<T = Record<string, unknown>>(): Promise<T | null>;
  all<T = Record<string, unknown>>(): Promise<{ results: T[]; success: true; meta: { changes: number } }>;
  run(): Promise<{ results: unknown[]; success: true; meta: { changes: number } }>;
}

export interface SqliteD1Harness {
  db: D1Database;
  sqlite: DatabaseSync;
  setFailureHook: (hook: ((sql: string, values: SQLInputValue[]) => void) | null) => void;
  close: () => void;
}

const isReturningOrSelect = (sql: string) =>
  /^\s*SELECT\b/i.test(sql) || /\bRETURNING\b/i.test(sql);

export const createSqliteD1 = (): SqliteD1Harness => {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec("PRAGMA foreign_keys = ON;");
  sqlite.exec(AUTH_MIGRATIONS);

  let failureHook: ((sql: string, values: SQLInputValue[]) => void) | null = null;

  const makeStatement = (sql: string, values: SQLInputValue[]): BoundStatement => {
    const executeSync = () => {
      failureHook?.(sql, values);
      const prepared = sqlite.prepare(sql);
      if (isReturningOrSelect(sql)) {
        const results = prepared.all(...values).map((row) => ({ ...row }));
        return { results, success: true as const, meta: { changes: results.length } };
      }
      const info = prepared.run(...values);
      return {
        results: [],
        success: true as const,
        meta: { changes: Number(info.changes ?? 0) },
      };
    };

    return {
      sql,
      values,
      executeSync,
      async first<T = Record<string, unknown>>() {
        const { results } = executeSync();
        return (results[0] as T | undefined) ?? null;
      },
      async all<T = Record<string, unknown>>() {
        const result = executeSync();
        return { ...result, results: result.results as T[] };
      },
      async run() {
        return executeSync();
      },
    };
  };

  const db = {
    prepare(sql: string) {
      const unbound = makeStatement(sql, []);
      return {
        bind(...values: unknown[]) {
          return makeStatement(sql, values as SQLInputValue[]);
        },
        first: unbound.first,
        all: unbound.all,
        run: unbound.run,
      };
    },
    async batch(statements: BoundStatement[]) {
      sqlite.exec("BEGIN");
      try {
        const results = statements.map((statement) => statement.executeSync());
        sqlite.exec("COMMIT");
        return results;
      } catch (error) {
        try {
          sqlite.exec("ROLLBACK");
        } catch {
          // SQLite may already have rolled back on certain errors.
        }
        throw error;
      }
    },
  } as unknown as D1Database;

  return {
    db,
    sqlite,
    setFailureHook: (hook) => {
      failureHook = hook;
    },
    close: () => sqlite.close(),
  };
};

export interface CookieSetCall {
  name: string;
  value: string;
  options?: Record<string, unknown>;
}

export interface CookieDeleteCall {
  name: string;
  options?: Record<string, unknown>;
}

export interface TestContextOptions {
  url?: string;
  method?: string;
  body?: unknown;
  rawBody?: string;
  headers?: Record<string, string>;
  cookies?: Record<string, string>;
  sameOrigin?: boolean;
  clientAddress?: string;
  throwClientAddress?: boolean;
}

export interface TestContextResult {
  context: AuthContext & { clientAddress: string };
  cookieStore: Map<string, string>;
  setCalls: CookieSetCall[];
  deleteCalls: CookieDeleteCall[];
}

export const createTestContext = (options: TestContextOptions = {}): TestContextResult => {
  const url = new URL(options.url ?? "https://threadshot.app/api/auth/test");
  const method = options.method ?? "POST";
  const headers = new Headers(options.headers);
  if (options.sameOrigin !== false && !headers.has("origin") && method !== "GET") {
    headers.set("origin", url.origin);
  }
  let body: string | undefined = options.rawBody;
  if (body === undefined && options.body !== undefined) {
    body = JSON.stringify(options.body);
    if (!headers.has("content-type")) {
      headers.set("content-type", "application/json");
    }
  }
  const request = new Request(url, {
    method,
    headers,
    body: method === "GET" || method === "HEAD" ? undefined : body,
  });

  const cookieStore = new Map<string, string>(Object.entries(options.cookies ?? {}));
  const setCalls: CookieSetCall[] = [];
  const deleteCalls: CookieDeleteCall[] = [];

  const cookies = {
    get(name: string) {
      const value = cookieStore.get(name);
      return value === undefined ? undefined : { value };
    },
    has(name: string) {
      return cookieStore.has(name);
    },
    set(name: string, value: string, cookieOptions?: Record<string, unknown>) {
      cookieStore.set(name, value);
      setCalls.push({ name, value, options: cookieOptions });
    },
    delete(name: string, cookieOptions?: Record<string, unknown>) {
      cookieStore.delete(name);
      deleteCalls.push({ name, options: cookieOptions });
    },
  } as unknown as AuthContext["cookies"];

  const context = {
    request,
    url,
    cookies,
  } as AuthContext & { clientAddress: string };

  Object.defineProperty(context, "clientAddress", {
    enumerable: true,
    get() {
      if (options.throwClientAddress) {
        throw new Error("clientAddress unavailable");
      }
      return options.clientAddress ?? "203.0.113.10";
    },
  });

  return { context, cookieStore, setCalls, deleteCalls };
};

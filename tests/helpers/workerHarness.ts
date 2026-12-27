import { registerHooks } from "node:module";
import type { APIContext } from "astro";

type MutableEnv = Partial<Cloudflare.Env> & Record<string, unknown>;

declare global {
  var __testWorkerEnv: MutableEnv | undefined;
}

const sharedEnv: MutableEnv = (globalThis.__testWorkerEnv ??= {});
const globals = globalThis as Record<string, unknown>;
globals.__BUILD_VERSION__ ??= "test";
globals.__PREVIEW_BUILD__ ??= false;

let hooksInstalled = false;

export const installSrcModuleHooks = () => {
  if (hooksInstalled) {
    return;
  }
  hooksInstalled = true;
  registerHooks({
    resolve(specifier, context, nextResolve) {
      if (specifier === "cloudflare:workers") {
        return { url: "mock:cloudflare:workers", shortCircuit: true };
      }
      if (
        specifier.startsWith(".") &&
        context.parentURL?.includes("/src/") &&
        !/\.(?:[cm]?[jt]s|json|svelte|astro)$/.test(specifier)
      ) {
        for (const candidate of [`${specifier}.ts`, `${specifier}/index.ts`]) {
          try {
            return nextResolve(candidate, context);
          } catch {
            // Try next candidate.
          }
        }
      }
      return nextResolve(specifier, context);
    },
    load(url, context, nextLoad) {
      if (url === "mock:cloudflare:workers") {
        return {
          format: "module",
          source: "export const env = globalThis.__testWorkerEnv;",
          shortCircuit: true,
        };
      }
      return nextLoad(url, context);
    },
  });
};

export const testEnv: MutableEnv = sharedEnv;

export const resetTestEnv = () => {
  for (const key of Object.keys(sharedEnv)) {
    delete sharedEnv[key];
  }
};

export interface CookieStore {
  values: Map<string, string>;
  deleted: string[];
  setCalls: Array<{ name: string; value: string; options?: Record<string, unknown> }>;
}

export const makeContext = (
  inputUrl: string,
  options: {
    method?: string;
    headers?: HeadersInit;
    body?: BodyInit | null;
    params?: Record<string, string>;
    cookies?: Record<string, string>;
    clientAddress?: string;
  } = {}
): { context: APIContext; cookies: CookieStore; waited: Promise<unknown>[] } => {
  const url = new URL(inputUrl);
  const request = new Request(url, {
    method: options.method ?? "GET",
    headers: options.headers,
    body: options.body ?? undefined,
  });
  const values = new Map<string, string>(Object.entries(options.cookies ?? {}));
  const deleted: string[] = [];
  const setCalls: CookieStore["setCalls"] = [];
  const waited: Promise<unknown>[] = [];

  const cookiesApi = {
    get: (name: string) => (values.has(name) ? { value: values.get(name)! } : undefined),
    has: (name: string) => values.has(name),
    set: (name: string, value: string, opts?: Record<string, unknown>) => {
      values.set(name, value);
      setCalls.push({ name, value, options: opts });
    },
    delete: (name: string) => {
      values.delete(name);
      deleted.push(name);
    },
  };

  const context = {
    request,
    url,
    params: options.params ?? {},
    clientAddress: options.clientAddress ?? "203.0.113.10",
    cookies: cookiesApi,
    locals: {
      cfContext: {
        waitUntil: (promise: Promise<unknown>) => {
          waited.push(promise);
        },
        passThroughOnException: () => {},
      },
    },
  } as unknown as APIContext;

  return { context, cookies: { values, deleted, setCalls }, waited };
};

export const makeMockKv = (initial: Record<string, string> = {}): KVNamespace & {
  store: Map<string, string>;
} => {
  const store = new Map<string, string>(Object.entries(initial));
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

export const makeMockLimiter = (success: boolean): RateLimit & { keys: string[] } => {
  const keys: string[] = [];
  return {
    keys,
    async limit({ key }: { key: string }) {
      keys.push(key);
      return { success };
    },
  };
};

export const makeMockCache = () => {
  const entries = new Map<string, Response>();
  const cache = {
    entries,
    async match(request: RequestInfo | URL) {
      const key = request instanceof Request ? request.url : String(request);
      const hit = entries.get(key);
      return hit ? hit.clone() : undefined;
    },
    async put(request: RequestInfo | URL, response: Response) {
      const key = request instanceof Request ? request.url : String(request);
      entries.set(key, response.clone());
    },
  };
  return cache;
};

export interface MockDbHandler {
  first?: (query: string, bindings: unknown[]) => unknown;
  all?: (query: string, bindings: unknown[]) => unknown[];
  run?: (query: string, bindings: unknown[]) => { changes?: number };
}

export const makeMockDb = (handler: MockDbHandler = {}): D1Database & {
  queries: Array<{ query: string; bindings: unknown[] }>;
} => {
  const queries: Array<{ query: string; bindings: unknown[] }> = [];

  const statementFor = (query: string, bindings: unknown[]): D1PreparedStatement => ({
    bind: (...values: unknown[]) => statementFor(query, values),
    async first<T = Record<string, unknown>>() {
      queries.push({ query, bindings });
      return (handler.first ? handler.first(query, bindings) : null) as T | null;
    },
    async all<T = Record<string, unknown>>() {
      queries.push({ query, bindings });
      const results = (handler.all ? handler.all(query, bindings) : []) as T[];
      return { results, success: true, meta: { changes: 0 } };
    },
    async run() {
      queries.push({ query, bindings });
      const meta = handler.run ? handler.run(query, bindings) : {};
      return { results: [], success: true, meta: { changes: meta.changes ?? 1 } };
    },
  });

  return {
    queries,
    prepare: (query: string) => statementFor(query, []),
    async batch<T = unknown>(statements: D1PreparedStatement[]) {
      const results: D1Result<T>[] = [];
      for (const stmt of statements) {
        results.push((await stmt.all()) as D1Result<T>);
      }
      return results;
    },
  };
};

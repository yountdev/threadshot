// The few Workers runtime types the server uses. Wrangler's full runtime types
// clash with the DOM types the editor needs, so `npm run types` only writes the
// bindings (worker-configuration.d.ts) and these fill in the rest.

interface KVNamespace {
  get(key: string): Promise<string | null>;
  put(key: string, value: string, options?: { expirationTtl?: number }): Promise<void>;
  delete(key: string): Promise<void>;
}

interface RateLimit {
  limit(options: { key: string }): Promise<{ success: boolean }>;
}

interface AnalyticsEngineDataset {
  writeDataPoint(point?: { indexes?: string[]; blobs?: string[]; doubles?: number[] }): void;
}

interface Fetcher {
  fetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response>;
}

interface BrowserRun {
  fetch: typeof fetch;
  launch?: (...args: unknown[]) => unknown;
  acquire?: (...args: unknown[]) => unknown;
  connectSession?: (...args: unknown[]) => unknown;
}

interface KVNamespace {
  get(key: string): Promise<string | null>;
  put(key: string, value: string, options?: { expirationTtl?: number }): Promise<void>;
  delete(key: string): Promise<void>;
}

interface ExecutionContext {
  waitUntil(promise: Promise<unknown>): void;
  passThroughOnException(): void;
}

// A stream R2 can store without buffering, since its length is known.
declare class FixedLengthStream extends TransformStream<Uint8Array, Uint8Array> {
  constructor(length: number | bigint);
}

interface CacheStorage {
  readonly default: Cache;
}

// Worker secrets, which `wrangler types` can't see.
declare namespace Cloudflare {
  interface Env {
    TURNSTILE_SECRET_KEY?: string;
    RECOVERY_CODE_KEY?: string;
    DEV_LOGIN_TOKEN?: string;
    ADMIN_USER_IDS?: string;
    LONG_VIDEO_USER_IDS?: string;
    ANALYTICS_READ_TOKEN?: string;
    SHARE_REPORT_KEY?: string;
    PHOTO_UPLOAD_URL?: string;
    PHOTO_UPLOAD_KEY?: string;
  }
}

declare module "cloudflare:workers" {
  export const env: Cloudflare.Env;
}

interface D1Result<T = Record<string, unknown>> {
  results: T[];
  success: boolean;
  meta: { changes: number };
}

interface D1PreparedStatement {
  bind(...values: unknown[]): D1PreparedStatement;
  first<T = Record<string, unknown>>(): Promise<T | null>;
  all<T = Record<string, unknown>>(): Promise<D1Result<T>>;
  run(): Promise<D1Result>;
}

interface D1Database {
  prepare(query: string): D1PreparedStatement;
  batch<T = unknown>(statements: D1PreparedStatement[]): Promise<D1Result<T>[]>;
}

type R2Range = { offset?: number; length?: number; suffix?: number };

interface R2Object {
  key: string;
  uploaded: Date;
  size?: number;
  httpEtag?: string;
  range?: R2Range;
  checksums?: { md5?: ArrayBuffer };
  httpMetadata?: { contentType?: string };
}

interface R2ObjectBody extends R2Object {
  body: ReadableStream;
}

interface R2Objects {
  objects: R2Object[];
  truncated: boolean;
  cursor?: string;
}

interface R2Bucket {
  get(key: string, options?: { range?: R2Range | Headers }): Promise<R2ObjectBody | null>;
  head(key: string): Promise<R2Object | null>;
  put(
    key: string,
    value: ArrayBuffer | ArrayBufferView | string | ReadableStream,
    options?: { httpMetadata?: { contentType?: string } }
  ): Promise<R2Object>;
  delete(keys: string | string[]): Promise<void>;
  list(options?: {
    prefix?: string;
    cursor?: string;
    startAfter?: string;
    limit?: number;
  }): Promise<R2Objects>;
}

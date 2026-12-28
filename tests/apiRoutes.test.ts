import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, test } from "node:test";

import {
  installSrcModuleHooks,
  makeContext,
  makeMockCache,
  makeMockDb,
  makeMockLimiter,
  resetTestEnv,
  testEnv,
} from "./helpers/workerHarness.ts";

const DAILY_QUOTAS_SQL = readFileSync(
  new URL("../migrations/0014_daily_quotas.sql", import.meta.url),
  "utf8"
);

installSrcModuleHooks();

const statsRoute = await import("../src/pages/api/stats.ts");
const redditRouteModule = await import("../src/server/redditRoute.ts");
const sourceRouteModule = await import("../src/server/sourceRoute.ts");
const logoutRoute = await import("../src/pages/api/auth/logout.ts");
const loginOptionsRoute = await import("../src/pages/api/auth/login-options.ts");
const recoverRoute = await import("../src/pages/api/auth/recover.ts");
const meRoute = await import("../src/pages/api/me/index.ts");
const animatedRoute = await import("../src/pages/api/animated.ts");
const reportRoute = await import("../src/pages/api/shares/[id]/report.ts");
const imgRoute = await import("../src/pages/api/img.ts");
const expressRoute = await import("../src/pages/api/express.ts");
const { CredentialsError } = await import("../src/server/reddit.ts");
const { UpstreamError } = await import("../src/server/upstream.ts");
const { HOST_SESSION_COOKIE } = await import("../src/server/authCore.ts");

const ORIGIN = "https://threadshot.app";
const originalCaches = globalThis.caches;

beforeEach(() => {
  resetTestEnv();
  const mockCache = makeMockCache();
  Object.defineProperty(globalThis, "caches", {
    value: { default: mockCache },
    configurable: true,
    writable: true,
  });
});

afterEach(() => {
  resetTestEnv();
  Object.defineProperty(globalThis, "caches", {
    value: originalCaches,
    configurable: true,
    writable: true,
  });
});

test("/api/stats enforces Origin and records valid export events", async () => {
  const points: unknown[] = [];
  testEnv.ANALYTICS = "on";
  testEnv.STATS_SAMPLE = "1";
  testEnv.EVENTS = {
    writeDataPoint: (point) => {
      points.push(point);
    },
  };

  const crossOrigin = makeContext(`${ORIGIN}/api/stats`, {
    method: "POST",
    headers: { origin: "https://evil.example" },
    body: JSON.stringify({ kind: "png", platform: "reddit" }),
  });
  const forbidden = await statsRoute.POST(crossOrigin.context);
  assert.equal(forbidden.status, 403);
  assert.equal(points.length, 0);

  const valid = makeContext(`${ORIGIN}/api/stats`, {
    method: "POST",
    headers: { origin: ORIGIN },
    body: JSON.stringify({
      format: "png",
      source: "reddit",
      outcome: "ok",
      reason: "none",
      delivery: "download",
      style: "custom",
      frame: "off",
      signedIn: false,
      device: "desktop",
      seconds: 1,
    }),
  });
  const accepted = await statsRoute.POST(valid.context);
  assert.equal(accepted.status, 204);
  assert.equal(accepted.headers.get("cache-control"), "no-store");
  assert.equal(points.length, 1);

  testEnv.STATS_LIMIT = makeMockLimiter(false);
  const limited = await statsRoute.POST(valid.context);
  assert.equal(limited.status, 204);
  assert.equal(points.length, 1);
});

test("redditRoute enforces CSRF, rate limit, body size, JSON parsing, and CredentialsError", async () => {
  const handler = redditRouteModule.redditRoute(
    (body) => (typeof body.id === "string" ? body.id : null),
    async (id) => {
      if (id === "bad-creds") {
        throw new CredentialsError("Bad credentials");
      }
      return redditRouteModule.reply({ id });
    }
  );

  const noOrigin = makeContext(`${ORIGIN}/api/reddit`, {
    method: "POST",
    body: JSON.stringify({ id: "abc" }),
  });
  assert.equal((await handler(noOrigin.context)).status, 403);

  testEnv.REDDIT_API_LIMIT = makeMockLimiter(false);
  const limited = await handler(
    makeContext(`${ORIGIN}/api/reddit`, {
      method: "POST",
      headers: { origin: ORIGIN },
      body: JSON.stringify({ id: "abc" }),
    }).context
  );
  assert.equal(limited.status, 429);
  assert.equal(limited.headers.get("retry-after"), "60");

  testEnv.REDDIT_API_LIMIT = makeMockLimiter(true);
  const tooLarge = await handler(
    makeContext(`${ORIGIN}/api/reddit`, {
      method: "POST",
      headers: { origin: ORIGIN },
      body: "x".repeat(70 * 1024),
    }).context
  );
  assert.equal(tooLarge.status, 413);

  const badJson = await handler(
    makeContext(`${ORIGIN}/api/reddit`, {
      method: "POST",
      headers: { origin: ORIGIN },
      body: "{not-json",
    }).context
  );
  assert.equal(badJson.status, 400);

  const badParams = await handler(
    makeContext(`${ORIGIN}/api/reddit`, {
      method: "POST",
      headers: { origin: ORIGIN },
      body: JSON.stringify({ id: 123 }),
    }).context
  );
  assert.equal(badParams.status, 400);

  const missingCreds = await handler(
    makeContext(`${ORIGIN}/api/reddit`, {
      method: "POST",
      headers: { origin: ORIGIN },
      body: JSON.stringify({ id: "t3_123" }),
    }).context
  );
  assert.equal(missingCreds.status, 401);
  assert.deepEqual(await missingCreds.json(), {
    error: "Add your Reddit client ID first.",
    code: "credentials",
  });

  const credsErr = await handler(
    makeContext(`${ORIGIN}/api/reddit`, {
      method: "POST",
      headers: { origin: ORIGIN },
      body: JSON.stringify({ id: "bad-creds", credentials: { clientId: "client-123" } }),
    }).context
  );
  assert.equal(credsErr.status, 401);
  assert.deepEqual(await credsErr.json(), { error: "Bad credentials", code: "credentials" });

  const ok = await handler(
    makeContext(`${ORIGIN}/api/reddit`, {
      method: "POST",
      headers: { origin: ORIGIN },
      body: JSON.stringify({ id: "t3_123", credentials: { clientId: "client-123" } }),
    }).context
  );
  assert.equal(ok.status, 200);
  assert.deepEqual(await ok.json(), { id: "t3_123" });
});

test("sourceRoute enforces client access, param validation, rate limits, edge cache, and errors", async () => {
  let loadCalls = 0;
  const handler = sourceRouteModule.sourceRoute({
    parse: (params) => params.get("id"),
    invalid: "Missing id",
    limit: "X_POST_LIMIT",
    load: async (id) => {
      loadCalls += 1;
      if (id === "missing") {
        throw new UpstreamError(404, "Not found");
      }
      if (id === "boom") {
        throw new Error("unexpected failure");
      }
      return { id, loaded: true };
    },
    cacheKey: (id, url) => `${url.origin}/api/x?id=${id}`,
    cache: sourceRouteModule.POST_CACHED,
    noAnswer: "Upstream unavailable",
  });

  const blocked = await handler(makeContext(`${ORIGIN}/api/x?id=1`).context);
  assert.equal(blocked.status, 403);

  const invalid = await handler(
    makeContext(`${ORIGIN}/api/x`, { headers: { "sec-fetch-site": "same-origin" } }).context
  );
  assert.equal(invalid.status, 400);

  testEnv.X_POST_LIMIT = makeMockLimiter(false);
  const limited = await handler(
    makeContext(`${ORIGIN}/api/x?id=1`, { headers: { "sec-fetch-site": "same-origin" } }).context
  );
  assert.equal(limited.status, 429);
  assert.equal(limited.headers.get("retry-after"), "60");

  testEnv.X_POST_LIMIT = makeMockLimiter(true);
  const first = makeContext(`${ORIGIN}/api/x?id=42`, {
    headers: { "sec-fetch-site": "same-origin" },
  });
  const firstRes = await handler(first.context);
  assert.equal(firstRes.status, 200);
  assert.deepEqual(await firstRes.json(), { id: "42", loaded: true });
  await Promise.all(first.waited);
  assert.equal(loadCalls, 1);

  // Cached response bypasses rate limiting and does not call load again.
  testEnv.X_POST_LIMIT = makeMockLimiter(false);
  const cachedRes = await handler(
    makeContext(`${ORIGIN}/api/x?id=42`, { headers: { "sec-fetch-site": "same-origin" } }).context
  );
  assert.equal(cachedRes.status, 200);
  assert.equal(loadCalls, 1);

  testEnv.X_POST_LIMIT = makeMockLimiter(true);
  const upstreamErr = await handler(
    makeContext(`${ORIGIN}/api/x?id=missing`, {
      headers: { "sec-fetch-site": "same-origin" },
    }).context
  );
  assert.equal(upstreamErr.status, 404);
  assert.deepEqual(await upstreamErr.json(), { error: "Not found" });

  const serverErr = await handler(
    makeContext(`${ORIGIN}/api/x?id=boom`, { headers: { "sec-fetch-site": "same-origin" } }).context
  );
  assert.equal(serverErr.status, 502);
  assert.deepEqual(await serverErr.json(), { error: "Upstream unavailable" });
});

test("auth routes enforce CSRF, rate limits, DB availability, and validation", async () => {
  const crossOriginLogout = makeContext(`${ORIGIN}/api/auth/logout`, {
    method: "POST",
    headers: { origin: "https://evil.example" },
  });
  assert.equal((await logoutRoute.POST(crossOriginLogout.context)).status, 403);

  const validLogout = makeContext(`${ORIGIN}/api/auth/logout`, {
    method: "POST",
    headers: { origin: ORIGIN },
    cookies: { [HOST_SESSION_COOKIE]: "session-token" },
  });
  const logoutRes = await logoutRoute.POST(validLogout.context);
  assert.equal(logoutRes.status, 200);
  assert.deepEqual(await logoutRes.json(), { signedOut: true });
  assert.ok(validLogout.cookies.deleted.includes(HOST_SESSION_COOKIE));

  testEnv.AUTH_LIMIT = makeMockLimiter(false);
  const limitedLogin = await loginOptionsRoute.POST(
    makeContext(`${ORIGIN}/api/auth/login-options`, {
      method: "POST",
      headers: { origin: ORIGIN },
    }).context
  );
  assert.equal(limitedLogin.status, 429);

  testEnv.AUTH_LIMIT = makeMockLimiter(true);
  const noDbLogin = await loginOptionsRoute.POST(
    makeContext(`${ORIGIN}/api/auth/login-options`, {
      method: "POST",
      headers: { origin: ORIGIN },
    }).context
  );
  assert.equal(noDbLogin.status, 503);

  testEnv.DB = makeMockDb();
  const badRecover = await recoverRoute.POST(
    makeContext(`${ORIGIN}/api/auth/recover`, {
      method: "POST",
      headers: { origin: ORIGIN },
      body: JSON.stringify({ code: "not-a-code" }),
    }).context
  );
  assert.equal(badRecover.status, 400);
});

test("/api/me enforces CSRF, authentication, DB fallback, and PATCH validation", async () => {
  assert.equal(
    (
      await meRoute.GET(
        makeContext(`${ORIGIN}/api/me`, { headers: { "sec-fetch-site": "same-site" } }).context
      )
    ).status,
    403
  );

  const noDb = await meRoute.GET(
    makeContext(`${ORIGIN}/api/me`, { headers: { "sec-fetch-site": "same-origin" } }).context
  );
  assert.equal(noDb.status, 200);
  assert.deepEqual(await noDb.json(), { available: false, user: null });

  testEnv.DB = makeMockDb();
  const anon = await meRoute.GET(
    makeContext(`${ORIGIN}/api/me`, { headers: { "sec-fetch-site": "same-origin" } }).context
  );
  assert.equal(anon.status, 200);
  assert.deepEqual(await anon.json(), { available: true, user: null, turnstileSiteKey: null });

  const unauthPatch = await meRoute.PATCH(
    makeContext(`${ORIGIN}/api/me`, {
      method: "PATCH",
      headers: { origin: ORIGIN },
      body: JSON.stringify({ historyEnabled: true }),
    }).context
  );
  assert.equal(unauthPatch.status, 401);

  testEnv.DB = makeMockDb({
    first: (query) => (query.includes("FROM sessions") ? { user_id: "user-1" } : null),
  });
  const emptyPatch = await meRoute.PATCH(
    makeContext(`${ORIGIN}/api/me`, {
      method: "PATCH",
      headers: { origin: ORIGIN },
      cookies: { [HOST_SESSION_COOKIE]: "valid-session" },
      body: JSON.stringify({}),
    }).context
  );
  assert.equal(emptyPatch.status, 400);
});

test("/api/animated enforces CSRF, auth, and D1 daily_quotas checks", async () => {
  assert.equal(
    (
      await animatedRoute.GET(
        makeContext(`${ORIGIN}/api/animated`, { headers: { "sec-fetch-site": "cross-site" } })
          .context
      )
    ).status,
    403
  );

  testEnv.DB = makeMockDb();
  const unauth = await animatedRoute.GET(
    makeContext(`${ORIGIN}/api/animated`, { headers: { "sec-fetch-site": "same-origin" } }).context
  );
  assert.equal(unauth.status, 401);
  assert.deepEqual(await unauth.json(), { available: false, reason: "signin", retryAfter: 0 });

  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec(DAILY_QUOTAS_SQL);

  interface BoundStmt {
    sql: string;
    values: unknown[];
  }
  const makeQuotaD1 = (failQuotas = false): D1Database => {
    const makeStmt = (sql: string, values: unknown[] = []): D1PreparedStatement & { _op: BoundStmt } => ({
      _op: { sql, values },
      bind(...next: unknown[]) {
        return makeStmt(sql, next);
      },
      async first<T>() {
        if (sql.includes("FROM sessions")) {
          return { user_id: "user-anim" } as T;
        }
        return null;
      },
      async all<T>() {
        if (failQuotas && sql.includes("daily_quotas")) {
          throw new Error("D1 unavailable");
        }
        return {
          results: sqlite.prepare(sql).all(...(values as never[])) as T[],
          success: true,
          meta: { changes: 0 },
        };
      },
      async run() {
        return { results: [], success: true, meta: { changes: 0 } };
      },
    });
    return {
      prepare: (sql: string) => makeStmt(sql),
      async batch<T = unknown>(statements: D1PreparedStatement[]) {
        if (failQuotas) {
          throw new Error("D1 unavailable");
        }
        sqlite.exec("BEGIN");
        try {
          const out = statements.map((stmt) => {
            const { sql, values } = (stmt as D1PreparedStatement & { _op: BoundStmt })._op;
            return {
              results: sqlite.prepare(sql).all(...(values as never[])) as T[],
              success: true,
              meta: { changes: 0 },
            };
          });
          sqlite.exec("COMMIT");
          return out;
        } catch (error) {
          sqlite.exec("ROLLBACK");
          throw error;
        }
      },
    };
  };

  testEnv.DB = makeQuotaD1(true);
  const unavailable = await animatedRoute.GET(
    makeContext(`${ORIGIN}/api/animated`, {
      headers: { "sec-fetch-site": "same-origin" },
      cookies: { [HOST_SESSION_COOKIE]: "valid-session" },
    }).context
  );
  assert.equal(unavailable.status, 429);

  testEnv.DB = makeQuotaD1(false);
  const available = await animatedRoute.GET(
    makeContext(`${ORIGIN}/api/animated`, {
      headers: { "sec-fetch-site": "same-origin" },
      cookies: { [HOST_SESSION_COOKIE]: "valid-session" },
    }).context
  );
  assert.equal(available.status, 200);
  assert.deepEqual(await available.json(), { available: true });

  const spent = await animatedRoute.POST(
    makeContext(`${ORIGIN}/api/animated`, {
      method: "POST",
      headers: { origin: ORIGIN },
      cookies: { [HOST_SESSION_COOKIE]: "valid-session" },
    }).context
  );
  assert.equal(spent.status, 200);
  const quotaRows = sqlite
    .prepare("SELECT prefix, bucket_type, count FROM daily_quotas ORDER BY bucket_type")
    .all() as { prefix: string; bucket_type: string; count: number }[];
  assert.ok(quotaRows.length >= 2);
  assert.ok(quotaRows.some((row) => row.prefix === "animated" && row.bucket_type === "account" && row.count === 1));
  assert.ok(quotaRows.some((row) => row.prefix === "animated" && row.bucket_type === "site" && row.count === 1));
});

test("/api/shares/[id]/report, /api/img, and /api/express enforce request boundaries", async () => {
  assert.equal(
    (
      await reportRoute.POST(
        makeContext(`${ORIGIN}/api/shares/abc12345/report`, {
          method: "POST",
          params: { id: "abc12345" },
        }).context
      )
    ).status,
    403
  );

  assert.equal(
    (
      await reportRoute.POST(
        makeContext(`${ORIGIN}/api/shares/bad!/report`, {
          method: "POST",
          headers: { origin: ORIGIN },
          params: { id: "bad!" },
        }).context
      )
    ).status,
    404
  );

  testEnv.DB = makeMockDb();
  const invalidReason = await reportRoute.POST(
    makeContext(`${ORIGIN}/api/shares/abcdefgh/report`, {
      method: "POST",
      headers: { origin: ORIGIN },
      params: { id: "abcdefgh" },
      body: JSON.stringify({ reason: "invalid" }),
    }).context
  );
  assert.equal(invalidReason.status, 400);

  assert.equal(
    (
      await imgRoute.GET(
        makeContext(`${ORIGIN}/api/img?u=https://i.redd.it/a.png`, {
          headers: { "sec-fetch-site": "same-site" },
        }).context
      )
    ).status,
    403
  );

  assert.equal(
    (
      await imgRoute.GET(
        makeContext(`${ORIGIN}/api/img?u=https://evil.example/a.png`, {
          headers: { "sec-fetch-site": "same-origin" },
        }).context
      )
    ).status,
    400
  );

  assert.equal(
    (
      await expressRoute.POST(
        makeContext(`${ORIGIN}/api/express`, { method: "POST" }).context
      )
    ).status,
    401
  );

  const missingBindings = await expressRoute.POST(
    makeContext(`${ORIGIN}/api/express`, {
      method: "POST",
      headers: { authorization: "Bearer tsk_example_key_1234567890" },
    }).context
  );
  assert.equal(missingBindings.status, 503);
});

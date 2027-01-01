import { withWorkerEnv } from "./helpers/apiBindings.ts";
import assert from "node:assert/strict";
import { describe, test } from "node:test";

import {
  createApiContext,
  createFakeKv,
  createFakeR2,
  createFakeRateLimit,
  createTestDb,
  seedSession,
  seedShare,
  seedUser,
  streamingBytes,
  validJpegBytes,
  validPngBytes,
} from "./helpers/routeHarness.ts";

const { onRequest } = await import("../src/middleware.ts");
const { HOUR_MS } = await import("../src/lib/time.ts");
const {
  currentUserId,
  endSession,
  isAllowedRequest,
  otherSessionsStatement,
  passesTurnstile,
  recoveryCodeLookupHashes,
  recoveryCodeStatements,
  requireUser,
  saveChallenge,
  startSession,
  takeChallenge,
  turnstileSiteKey,
} = await import("../src/server/accounts.ts");
const { HOST_SESSION_COOKIE } = await import("../src/server/authCore.ts");
const { edgeCached, limitVisitor, visitorOf } = await import("../src/server/edge.ts");
const { KEY_PREFIX } = await import("../src/server/expressCore.ts");
const { fail, json, NOT_CACHED, readJson } = await import("../src/server/http.ts");
const { isAdminAction, runAdminAction } = await import("../src/server/shareAdmin.ts");
const {
  deleteShareImages,
  imageHeaders,
  reporterKey,
  requireAdmin,
  shareStore,
} = await import("../src/server/shares.ts");
const {
  createShortcutKey,
  deleteShortcutKey,
  shortcutKeyUser,
  touchShortcutKey,
} = await import("../src/server/shortcutKeys.ts");

const { default: worker } = await import("../src/worker.ts");

describe("src/server/shortcutKeys.ts", () => {
  test("creates a prefixed key, rotates away the previous key, and looks up owner", async () => {
    const db = createTestDb();
    try {
      await seedUser(db, "user-1");

      const firstKey = await createShortcutKey(db, "user-1", 1000);
      assert.ok(firstKey.startsWith(KEY_PREFIX));
      assert.deepEqual(await shortcutKeyUser(db, firstKey), {
        user_id: "user-1",
        last_used_at: null,
      });

      const secondKey = await createShortcutKey(db, "user-1", 2000);
      assert.notEqual(secondKey, firstKey);
      assert.equal(await shortcutKeyUser(db, firstKey), null);
      assert.deepEqual(await shortcutKeyUser(db, secondKey), {
        user_id: "user-1",
        last_used_at: null,
      });
    } finally {
      db.close();
    }
  });

  test("touchShortcutKey records last_used_at and deleteShortcutKey revokes the key", async () => {
    const db = createTestDb();
    try {
      await seedUser(db, "user-2");
      const key = await createShortcutKey(db, "user-2", 1000);

      await touchShortcutKey(db, key, 5555);
      assert.deepEqual(await shortcutKeyUser(db, key), {
        user_id: "user-2",
        last_used_at: 5555,
      });

      await deleteShortcutKey(db, "user-2");
      assert.equal(await shortcutKeyUser(db, key), null);
    } finally {
      db.close();
    }
  });
});

describe("src/server/http.ts", () => {
  test("json and fail produce JSON responses with Cache-Control: no-store by default", async () => {
    const ok = json({ ok: true }, 201);
    assert.equal(ok.status, 201);
    assert.equal(ok.headers.get("Cache-Control"), NOT_CACHED["Cache-Control"]);
    assert.deepEqual(await ok.json(), { ok: true });

    const err = fail(422, "Bad input");
    assert.equal(err.status, 422);
    assert.deepEqual(await err.json(), { error: "Bad input" });
  });

  test("readJson parses valid objects and preserves empty-body compatibility", async () => {
    const valid = new Request("https://threadshot.app/api/test", {
      method: "POST",
      body: JSON.stringify({ mode: "register", count: 2 }),
    });
    assert.deepEqual(await readJson(valid), { mode: "register", count: 2 });

    const empty = new Request("https://threadshot.app/api/test", { method: "POST" });
    assert.deepEqual(await readJson(empty), {});

    const whitespace = new Request("https://threadshot.app/api/test", {
      method: "POST",
      body: "   \n\t  ",
    });
    assert.deepEqual(await readJson(whitespace), {});
  });

  test("readJson returns HTTP 400 on malformed JSON or non-object JSON values", async () => {
    for (const raw of ["{bad", "[1,2,3]", "null", '"hello"', "42"]) {
      const req = new Request("https://threadshot.app/api/test", { method: "POST", body: raw });
      const result = await readJson(req);
      assert.ok(result instanceof Response, `expected 400 Response for ${raw}`);
      assert.equal(result.status, 400);
    }
  });

  test("readJson returns HTTP 413 for payloads over 64 KiB (declared or streamed)", async () => {
    const oversized = JSON.stringify({ data: "x".repeat(70_000) });
    const declaredReq = new Request("https://threadshot.app/api/test", {
      method: "POST",
      headers: { "Content-Length": String(oversized.length) },
      body: oversized,
    });
    const declaredResult = await readJson(declaredReq);
    assert.ok(declaredResult instanceof Response);
    assert.equal(declaredResult.status, 413);

    const spoofedStreamReq = new Request("https://threadshot.app/api/test", {
      method: "POST",
      headers: { "Content-Length": "16" },
      body: streamingBytes(70_000),
      duplex: "half",
    } as RequestInit);
    const streamedResult = await readJson(spoofedStreamReq);
    assert.ok(streamedResult instanceof Response);
    assert.equal(streamedResult.status, 413);
  });
});

describe("src/server/edge.ts", () => {
  test("visitorOf returns clientAddress and falls back to unknown when Astro throws", () => {
    const normal = createApiContext({ clientAddress: "198.51.100.42" });
    assert.equal(visitorOf(normal.context), "198.51.100.42");

    const throwing = createApiContext({
      clientAddress: () => {
        throw new Error("no client address");
      },
    });
    assert.equal(visitorOf(throwing.context), "unknown");
  });

  test("limitVisitor allows missing bindings, enforces limits, and fails open on limiter rejections", async () => {
    const { context } = createApiContext({ clientAddress: "198.51.100.7" });

    await withWorkerEnv({}, async () => {
      assert.equal(await limitVisitor("AUTH_LIMIT", context), 0);
    });

    const limiter = createFakeRateLimit({ failAfter: 1 });
    await withWorkerEnv({ AUTH_LIMIT: limiter }, async () => {
      assert.equal(await limitVisitor("AUTH_LIMIT", context), 0);
      assert.equal(await limitVisitor("AUTH_LIMIT", context, "custom-key"), 60);
      assert.deepEqual(limiter.calls, ["198.51.100.7", "custom-key"]);
    });

    const failingLimiter = createFakeRateLimit({ error: new Error("transient binding outage") });
    await withWorkerEnv({ AUTH_LIMIT: failingLimiter }, async () => {
      assert.equal(await limitVisitor("AUTH_LIMIT", context), 0);
      assert.deepEqual(failingLimiter.calls, ["198.51.100.7"]);
    });
  });

  test("edgeCached returns cache hits and stores responses with s-maxage via waitUntil", async () => {
    const store = new Map<string, Response>();
    const fakeCache = {
      async match(request: Request) {
        return store.get(request.url)?.clone();
      },
      async put(request: Request, response: Response) {
        store.set(request.url, response.clone());
      },
    };
    const previousCaches = (globalThis as Record<string, unknown>).caches;
    (globalThis as Record<string, unknown>).caches = { default: fakeCache };

    try {
      const first = createApiContext({ url: "https://threadshot.app/api/x?id=1" });
      let loads = 0;
      const res1 = await edgeCached(first.context, async () => {
        loads++;
        return new Response("payload", {
          headers: { "Cache-Control": "public, s-maxage=300" },
        });
      });
      await first.flushWaitUntil();
      assert.equal(await res1.text(), "payload");
      assert.equal(loads, 1);

      const second = createApiContext({ url: "https://threadshot.app/api/x?id=1" });
      const res2 = await edgeCached(second.context, async () => {
        loads++;
        return new Response("should-not-load");
      });
      assert.equal(await res2.text(), "payload");
      assert.equal(loads, 1);
    } finally {
      if (previousCaches === undefined) {
        delete (globalThis as Record<string, unknown>).caches;
      } else {
        (globalThis as Record<string, unknown>).caches = previousCaches;
      }
    }
  });
});

describe("src/server/accounts.ts", () => {
  test("isAllowedRequest rejects cross-site and same-site sec-fetch-site on all mutating methods", () => {
    for (const method of ["POST", "PUT", "PATCH", "DELETE"]) {
      for (const site of ["cross-site", "same-site"]) {
        const { context } = createApiContext({
          method,
          sameOrigin: false,
          headers: {
            origin: "https://threadshot.app",
            "sec-fetch-site": site,
          },
        });
        assert.equal(
          isAllowedRequest(context),
          false,
          `expected ${method} with sec-fetch-site: ${site} to be rejected`
        );
      }

      const allowed = createApiContext({
        method,
        sameOrigin: false,
        headers: {
          origin: "https://threadshot.app",
          "sec-fetch-site": "same-origin",
        },
      });
      assert.equal(isAllowedRequest(allowed.context), true);

      const missingOrigin = createApiContext({
        method,
        sameOrigin: false,
        headers: { "sec-fetch-site": "same-origin" },
      });
      assert.equal(isAllowedRequest(missingOrigin.context), false);
    }
  });

  test("isAllowedRequest handles GET sec-fetch-site, origin, and referer rules", () => {
    assert.equal(
      isAllowedRequest(
        createApiContext({
          method: "GET",
          sameOrigin: false,
          headers: { "sec-fetch-site": "cross-site", referer: "https://threadshot.app/" },
        }).context
      ),
      false
    );
    assert.equal(
      isAllowedRequest(
        createApiContext({
          method: "GET",
          sameOrigin: false,
          headers: { "sec-fetch-site": "same-origin" },
        }).context
      ),
      true
    );
    assert.equal(
      isAllowedRequest(
        createApiContext({
          method: "GET",
          sameOrigin: false,
          headers: { referer: "https://threadshot.app/settings" },
        }).context
      ),
      true
    );
    assert.equal(
      isAllowedRequest(
        createApiContext({
          method: "GET",
          sameOrigin: false,
          headers: { referer: "https://evil.example/" },
        }).context
      ),
      false
    );
  });

  test("session lifecycle, otherSessionsStatement, and one-time challenges work against D1", async () => {
    const db = createTestDb();
    try {
      await seedUser(db, "u1");
      const first = createApiContext({ method: "POST" });
      await startSession(db, first.context, "u1");
      const token1 = first.cookies.get(HOST_SESSION_COOKIE);
      assert.ok(token1);
      assert.equal(await currentUserId(db, first.context), "u1");

      const second = createApiContext({ method: "POST" });
      await startSession(db, second.context, "u1");
      assert.equal(await currentUserId(db, second.context), "u1");

      await (await otherSessionsStatement(db, second.context, "u1")).run();
      assert.equal(await currentUserId(db, first.context), null);
      assert.equal(await currentUserId(db, second.context), "u1");

      await endSession(db, second.context);
      assert.equal(await currentUserId(db, second.context), null);

      const challengeId = await saveChallenge(db, "challenge-abc", "register", "u1");
      const taken = await takeChallenge(db, challengeId);
      assert.equal(taken?.challenge, "challenge-abc");
      assert.equal(taken?.kind, "register");
      assert.equal(await takeChallenge(db, challengeId), null);
    } finally {
      db.close();
    }
  });

  test("recovery codes, turnstile helpers, and requireUser status codes", async () => {
    const db = createTestDb();
    try {
      await seedUser(db, "u1");
      const { cookies } = await seedSession(db, "u1");

      await withWorkerEnv({ RECOVERY_CODE_KEY: "secret-key" }, async () => {
        const { codes, statements } = await recoveryCodeStatements(db, "u1");
        await db.batch(statements);
        assert.equal(codes.length, 10);
        const hashes = await recoveryCodeLookupHashes(codes[0]);
        assert.equal(hashes.length, 2);
        const found = await db
          .prepare("SELECT user_id FROM recovery_codes WHERE code_hash = ?")
          .bind(hashes[0])
          .first<{ user_id: string }>();
        assert.equal(found?.user_id, "u1");
      });

      await withWorkerEnv({}, async () => {
        assert.equal(turnstileSiteKey(), null);
        assert.equal(await passesTurnstile(null, null), true);
      });

      await withWorkerEnv(
        { TURNSTILE_SECRET_KEY: "secret", TURNSTILE_SITE_KEY: "0x4AAAAAAGafLgQTKbCWBH30" },
        async () => {
          assert.equal(turnstileSiteKey(), "0x4AAAAAAGafLgQTKbCWBH30");
          assert.equal(await passesTurnstile("", null), false);
        }
      );

      const crossSite = createApiContext({
        method: "POST",
        sameOrigin: false,
        headers: { origin: "https://threadshot.app", "sec-fetch-site": "cross-site" },
      });
      const res403 = await withWorkerEnv({ DB: db }, () => requireUser(crossSite.context));
      assert.ok(res403 instanceof Response && res403.status === 403);

      const noDb = createApiContext({ method: "GET" });
      const res503 = await withWorkerEnv({}, () => requireUser(noDb.context));
      assert.ok(res503 instanceof Response && res503.status === 503);

      const anon = createApiContext({ method: "GET" });
      const res401 = await withWorkerEnv({ DB: db }, () => requireUser(anon.context));
      assert.ok(res401 instanceof Response && res401.status === 401);

      const authed = createApiContext({ method: "GET", cookies });
      const ok = await withWorkerEnv({ DB: db }, () => requireUser(authed.context));
      assert.ok(!(ok instanceof Response));
      assert.equal(ok.userId, "u1");
    } finally {
      db.close();
    }
  });
});

describe("src/server/shares.ts", () => {
  test("shareStore and deleteShareImages remove all parts from R2", async () => {
    const bucket = createFakeR2();
    bucket.seed("shares/aaaaaaaa", validPngBytes());
    bucket.seed("shares/aaaaaaaa/2", validPngBytes());
    bucket.seed("shares/bbbbbbbb", validPngBytes());

    await withWorkerEnv({}, () => {
      assert.equal(shareStore(), null);
    });

    await withWorkerEnv({ SHARES: bucket }, async () => {
      assert.equal(shareStore(), bucket);
      await deleteShareImages([{ id: "aaaaaaaa", parts: 2 }]);
      assert.deepEqual([...bucket.objects.keys()], ["shares/bbbbbbbb"]);
    });
  });

  test("reporterKey produces deterministic 32-char hashes that differ with secrets", async () => {
    const plain = await withWorkerEnv({}, () => reporterKey("198.51.100.1", "aaaaaaaa"));
    const keyed = await withWorkerEnv({ SHARE_REPORT_KEY: "report-secret" }, () =>
      reporterKey("198.51.100.1", "aaaaaaaa")
    );
    assert.equal(plain.length, 32);
    assert.equal(keyed.length, 32);
    assert.notEqual(plain, keyed);
  });

  test("requireAdmin returns 403 on cross-site, 404 on unauthenticated or non-admin, and auth for admins", async () => {
    const db = createTestDb();
    try {
      await seedUser(db, "admin-1");
      await seedUser(db, "member-1");
      const adminSession = await seedSession(db, "admin-1");
      const memberSession = await seedSession(db, "member-1");

      await withWorkerEnv({ DB: db, ADMIN_USER_IDS: "admin-1" }, async () => {
        const crossSite = createApiContext({
          method: "POST",
          sameOrigin: false,
          headers: { origin: "https://threadshot.app", "sec-fetch-site": "cross-site" },
          cookies: adminSession.cookies,
        });
        const res403 = await requireAdmin(crossSite.context);
        assert.ok(res403 instanceof Response && res403.status === 403);

        const unauth = createApiContext({ method: "POST" });
        const resUnauth = await requireAdmin(unauth.context);
        assert.ok(resUnauth instanceof Response && resUnauth.status === 404);

        const nonAdmin = createApiContext({ method: "POST", cookies: memberSession.cookies });
        const resNonAdmin = await requireAdmin(nonAdmin.context);
        assert.ok(resNonAdmin instanceof Response && resNonAdmin.status === 404);

        const admin = createApiContext({ method: "POST", cookies: adminSession.cookies });
        const ok = await requireAdmin(admin.context);
        assert.ok(!(ok instanceof Response));
        assert.equal(ok.userId, "admin-1");
      });
    } finally {
      db.close();
    }
  });

  test("imageHeaders normalizes content type and sets hardening headers", () => {
    const jpeg = imageHeaders("image/jpeg", "public, max-age=60", "same-origin");
    assert.equal(jpeg["Content-Type"], "image/jpeg");
    assert.equal(jpeg["Cross-Origin-Resource-Policy"], "same-origin");
    assert.equal(jpeg["X-Content-Type-Options"], "nosniff");

    const fallback = imageHeaders("image/svg+xml", "no-store");
    assert.equal(fallback["Content-Type"], "image/png");
    assert.equal(fallback["Cross-Origin-Resource-Policy"], "cross-origin");
  });
});

describe("src/server/shareAdmin.ts", () => {
  const NOW = Date.UTC(2026, 11, 20, 12, 0);

  test("isAdminAction validates allowed actions", () => {
    assert.equal(isAdminAction("restore"), true);
    assert.equal(isAdminAction("remove-csam"), true);
    assert.equal(isAdminAction("delete"), false);
    assert.equal(isAdminAction(null), false);
  });

  test("runAdminAction handles missing shares, dismiss, and restore", async () => {
    const db = createTestDb();
    try {
      await seedUser(db, "u1");
      await seedShare(db, "u1", "aaaaaaaa", { now: NOW, status: "held" });
      await db
        .prepare(
          "INSERT INTO share_reports (id, share_id, created_at, reason, reporter) VALUES ('r1', 'aaaaaaaa', ?, 'spam', 'rep1')"
        )
        .bind(NOW)
        .run();

      const missing = await runAdminAction(db, "zzzzzzzz", "dismiss", NOW);
      assert.deepEqual(missing, { ok: false, status: 404, error: "No link with that id." });

      const storage = createFakeR2();
      storage.seed("shares/aaaaaaaa", validPngBytes());
      const restored = await runAdminAction(db, "aaaaaaaa", "restore", NOW + 1000, storage);
      assert.equal(restored.ok, true);
      const row = await db
        .prepare("SELECT status, reports, restored_at FROM shares WHERE id = 'aaaaaaaa'")
        .first<{ status: string; reports: number; restored_at: number | null }>();
      assert.deepEqual(row, { status: "live", reports: 0, restored_at: NOW + 1000 });

      const dismissed = await runAdminAction(db, "aaaaaaaa", "dismiss", NOW + 2000);
      assert.equal(dismissed.ok, true);
    } finally {
      db.close();
    }
  });

  test("runAdminAction remove blocks MD5, takes down duplicate shares, and deletes R2 images", async () => {
    const db = createTestDb();
    const bucket = createFakeR2();
    try {
      await seedUser(db, "u1");
      await seedUser(db, "u2");
      await seedShare(db, "u1", "aaaaaaaa", { now: NOW, status: "live", md5: "deadbeef" });
      await seedShare(db, "u2", "bbbbbbbb", { now: NOW, status: "live", md5: "deadbeef" });
      bucket.seed("shares/aaaaaaaa", validPngBytes());
      bucket.seed("shares/bbbbbbbb", validPngBytes());

      await withWorkerEnv({ SHARES: bucket }, async () => {
        const result = await runAdminAction(db, "aaaaaaaa", "remove", NOW + 5000, bucket);
        assert.equal(result.ok, true);
      });

      const statuses = (
        await db.prepare("SELECT id, status, removed_reason FROM shares ORDER BY id").all<{
          id: string;
          status: string;
          removed_reason: string;
        }>()
      ).results;
      assert.deepEqual(statuses, [
        { id: "aaaaaaaa", status: "removed", removed_reason: "rules" },
        { id: "bbbbbbbb", status: "removed", removed_reason: "same image" },
      ]);
      assert.equal(bucket.objects.size, 0);
      const block = await db
        .prepare("SELECT kind, value FROM share_blocks WHERE kind = 'md5' AND value = 'deadbeef'")
        .first<{ kind: string; value: string }>();
      assert.deepEqual(block, { kind: "md5", value: "deadbeef" });
    } finally {
      db.close();
    }
  });

  test("runAdminAction remove-csam preserves image, blocks user, and unblock-user restores ability", async () => {
    const db = createTestDb();
    const bucket = createFakeR2();
    try {
      await seedUser(db, "u1");
      await seedShare(db, "u1", "cccccccc", { now: NOW, status: "held", md5: "cafebabe" });
      await seedShare(db, "u1", "dddddddd", { now: NOW, status: "live", md5: "11223344" });
      bucket.seed("shares/cccccccc", validPngBytes(), { contentType: "image/png" });
      bucket.seed("shares/dddddddd", validPngBytes(), { contentType: "image/png" });

      await withWorkerEnv({ SHARES: bucket }, async () => {
        const result = await runAdminAction(db, "cccccccc", "remove-csam", NOW + 1000, bucket);
        assert.equal(result.ok, true);
        assert.match(result.message, /preserved/i);
      });

      const preserved = await db.prepare("SELECT preserved_prefix FROM shares WHERE id = ?").bind("cccccccc").first<{ preserved_prefix: string }>();
      assert.ok(preserved?.preserved_prefix);
      assert.equal(bucket.objects.has("preserved/cccccccc/" + preserved.preserved_prefix + "/1"), true);
      assert.equal(bucket.objects.has("shares/cccccccc"), false);
      assert.equal(bucket.objects.has("shares/dddddddd"), false);

      const blockedUser = await db
        .prepare("SELECT value FROM share_blocks WHERE kind = 'user' AND value = 'u1'")
        .first<{ value: string }>();
      assert.equal(blockedUser?.value, "u1");

      const unblocked = await runAdminAction(db, "cccccccc", "unblock-user", NOW + 2000);
      assert.equal(unblocked.ok, true);
      const afterUnblock = await db
        .prepare("SELECT value FROM share_blocks WHERE kind = 'user' AND value = 'u1'")
        .first();
      assert.equal(afterUnblock, null);
    } finally {
      db.close();
    }
  });
});

describe("src/middleware.ts", () => {
  test("onRequest adds default security headers without overwriting existing ones", async () => {
    const { context } = createApiContext({ url: "https://threadshot.app/" });
    const response = await onRequest(context, async () =>
      new Response("ok", {
        headers: {
          "Content-Security-Policy": "default-src 'none'; sandbox",
        },
      })
    );
    assert.ok(response instanceof Response);
    assert.equal(response.headers.get("X-Content-Type-Options"), "nosniff");
    assert.equal(response.headers.get("Referrer-Policy"), "strict-origin-when-cross-origin");
    assert.equal(response.headers.get("X-Frame-Options"), "DENY");
    assert.equal(response.headers.get("Content-Security-Policy"), "default-src 'none'; sandbox");
  });

  test("onRequest clones responses whose headers are immutable", async () => {
    const { context } = createApiContext({ url: "https://threadshot.app/redirect" });
    const immutable = Response.redirect("https://threadshot.app/docs", 302);
    const response = await onRequest(context, async () => immutable);
    assert.ok(response instanceof Response);
    assert.equal(response.status, 302);
    assert.equal(response.headers.get("Location"), "https://threadshot.app/docs");
    assert.equal(response.headers.get("X-Content-Type-Options"), "nosniff");
    assert.equal(response.headers.get("X-Frame-Options"), "DENY");
    assert.equal(response.headers.get("Content-Security-Policy"), "frame-ancestors 'none'");
  });
});

describe("src/worker.ts", () => {
  test("worker.scheduled exits cleanly when DB binding is absent", async () => {
    await worker.scheduled({}, {});
  });

  test("worker.scheduled runs share and thumbnail cleanup and isolates errors between them", async () => {
    const db = createTestDb();
    const sharesBucket = createFakeR2();
    const thumbnailsBucket = createFakeR2();
    const limitsKv = createFakeKv();
    const origLog = console.log;
    const origError = console.error;
    console.log = () => {};
    console.error = () => {};

    try {
      const oldTime = Date.now() - 4 * HOUR_MS;
      await seedUser(db, "u1", { now: oldTime, thumbnailsEnabled: true });
      await seedShare(db, "u1", "aaaaaaaa", {
        now: oldTime,
        status: "live",
        expiresAt: oldTime + 1000,
      });
      sharesBucket.seed("shares/aaaaaaaa", validPngBytes(), { uploaded: new Date(oldTime) });
      thumbnailsBucket.seed("thumbnails/u1/orphan-export.jpg", validJpegBytes(), {
        uploaded: new Date(oldTime),
      });

      await worker.scheduled(
        {},
        {
          DB: db,
          SHARES: sharesBucket,
          THUMBNAILS: thumbnailsBucket,
          LIMITS: limitsKv,
        }
      );

      const shareRow = await db
        .prepare("SELECT status FROM shares WHERE id = 'aaaaaaaa'")
        .first<{ status: string }>();
      assert.equal(shareRow?.status, "expired");
      assert.equal(sharesBucket.objects.has("shares/aaaaaaaa"), false);
      assert.equal(thumbnailsBucket.objects.has("thumbnails/u1/orphan-export.jpg"), false);

      thumbnailsBucket.seed("thumbnails/u1/orphan-two.jpg", validJpegBytes(), {
        uploaded: new Date(oldTime),
      });
      const brokenSharesBucket = {
        async list() {
          throw new Error("R2 outage");
        },
        async delete() {
          throw new Error("R2 outage");
        },
      };
      await worker.scheduled(
        {},
        {
          DB: db,
          SHARES: brokenSharesBucket,
          THUMBNAILS: thumbnailsBucket,
          LIMITS: limitsKv,
        }
      );
      assert.equal(thumbnailsBucket.objects.has("thumbnails/u1/orphan-two.jpg"), false);
    } finally {
      console.log = origLog;
      console.error = origError;
      db.close();
    }
  });
});

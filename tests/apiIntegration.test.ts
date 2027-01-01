import { withWorkerEnv } from "./helpers/apiBindings.ts";
import assert from "node:assert/strict";
import { test } from "node:test";

import {
  createApiContext,
  createFakeKv,
  createFakeR2,
  createFakeRateLimit,
  createTestDb,
  seedExport,
  seedSession,
  seedShare,
  seedUser,
  streamingBytes,
  validJpegBytes,
  validPngBytes,
} from "./helpers/routeHarness.ts";

const { POST: adminShareAction } = await import("../src/pages/api/admin/shares/[id].ts");
const { POST: recoverAccount } = await import("../src/pages/api/auth/recover.ts");
const { POST: registerOptions } = await import("../src/pages/api/auth/register-options.ts");
const {
  GET: getThumbnail,
  PUT: putThumbnail,
} = await import("../src/pages/api/me/exports/[id]/thumbnail.ts");
const { DELETE: deleteMe, GET: getMe, PATCH: patchMe } = await import("../src/pages/api/me/index.ts");
const { PUT: putShareImage } = await import("../src/pages/api/me/shares/[id]/image.ts");
const {
  DELETE: deleteShares,
  GET: listShares,
  POST: createShare,
} = await import("../src/pages/api/me/shares/index.ts");
const { recoveryCodeStatements } = await import("../src/server/accounts.ts");
const { HOST_SESSION_COOKIE } = await import("../src/server/authCore.ts");
const { THUMBNAIL_MAX_BYTES, thumbnailKey } = await import("../src/server/historyCore.ts");
const { SHARE_MAX_BYTES, shareKey } = await import("../src/server/sharesCore.ts");
const { createShortcutKey, shortcutKeyUser } = await import("../src/server/shortcutKeys.ts");


test("POST /api/auth/register-options rejects malformed/oversized JSON, blocks cross-site, allows empty body, and survives limiter errors", async () => {
  const db = createTestDb();
  try {
    const failingLimiter = createFakeRateLimit({ error: new Error("rate limiter unavailable") });
    await withWorkerEnv({ DB: db, AUTH_LIMIT: failingLimiter }, async () => {
      // Cross-site and same-site POST rejected with 403.
      for (const site of ["cross-site", "same-site"]) {
        const cross = createApiContext({
          url: "https://threadshot.app/api/auth/register-options",
          method: "POST",
          sameOrigin: false,
          headers: { origin: "https://threadshot.app", "sec-fetch-site": site },
        });
        const res = await registerOptions(cross.context);
        assert.equal(res.status, 403);
      }

      // Malformed JSON returns 400.
      const malformed = createApiContext({
        url: "https://threadshot.app/api/auth/register-options",
        method: "POST",
        body: "{not valid json",
      });
      assert.equal((await registerOptions(malformed.context)).status, 400);

      // Oversized JSON (> 64 KiB) returns 413.
      const huge = createApiContext({
        url: "https://threadshot.app/api/auth/register-options",
        method: "POST",
        body: JSON.stringify({ pad: "a".repeat(70_000) }),
      });
      assert.equal((await registerOptions(huge.context)).status, 413);

      // Empty POST body remains compatible and succeeds even when AUTH_LIMIT throws.
      const empty = createApiContext({
        url: "https://threadshot.app/api/auth/register-options",
        method: "POST",
      });
      const ok = await registerOptions(empty.context);
      assert.equal(ok.status, 200);
      const data = (await ok.json()) as { challengeId: string; options: { challenge: string } };
      assert.ok(data.challengeId);
      assert.ok(data.options.challenge);
    });
  } finally {
    db.close();
  }
});

test("POST /api/auth/recover signs in with a valid recovery code and revokes shortcut keys", async () => {
  const db = createTestDb();
  try {
    await seedUser(db, "u1");
    const shortcutKey = await createShortcutKey(db, "u1", Date.now());
    const { codes, statements } = await withWorkerEnv({}, () => recoveryCodeStatements(db, "u1"));
    await db.batch(statements);

    await withWorkerEnv({ DB: db }, async () => {
      const badJson = createApiContext({
        url: "https://threadshot.app/api/auth/recover",
        method: "POST",
        body: "{broken",
      });
      assert.equal((await recoverAccount(badJson.context)).status, 400);

      const req = createApiContext({
        url: "https://threadshot.app/api/auth/recover",
        method: "POST",
        json: { code: codes[0] },
      });
      const res = await recoverAccount(req.context);
      assert.equal(res.status, 200);
      assert.deepEqual(await res.json(), { signedIn: true, recovered: true });
      assert.ok(req.cookies.get(HOST_SESSION_COOKIE));
      assert.equal(await shortcutKeyUser(db, shortcutKey), null);
    });
  } finally {
    db.close();
  }
});

test("GET/PATCH/DELETE /api/me applies multi-field boolean updates, cleans up thumbnails, and enforces CSRF", async () => {
  const db = createTestDb();
  const thumbnails = createFakeR2();
  const shares = createFakeR2();
  try {
    await seedUser(db, "u1", {
      historyEnabled: true,
      thumbnailsEnabled: true,
      photoUploadEnabled: false,
    });
    const { cookies } = await seedSession(db, "u1");
    await seedExport(db, "u1", "exp-1", { hasThumbnail: true });
    thumbnails.seed(thumbnailKey("u1", "exp-1"), validJpegBytes());

    await withWorkerEnv({ DB: db, THUMBNAILS: thumbnails, SHARES: shares }, async () => {
      // CSRF rejection on PATCH with sec-fetch-site: same-site.
      const sameSite = createApiContext({
        url: "https://threadshot.app/api/me",
        method: "PATCH",
        sameOrigin: false,
        headers: { origin: "https://threadshot.app", "sec-fetch-site": "same-site" },
        cookies,
        json: { historyEnabled: false },
      });
      assert.equal((await patchMe(sameSite.context)).status, 403);

      // Multi-field update applies all three flags at once and deletes thumbnails when disabled.
      const multi = createApiContext({
        url: "https://threadshot.app/api/me",
        method: "PATCH",
        cookies,
        json: {
          historyEnabled: false,
          thumbnailsEnabled: false,
          photoUploadEnabled: true,
        },
      });
      const patchRes = await patchMe(multi.context);
      assert.equal(patchRes.status, 200);
      assert.deepEqual(await patchRes.json(), {
        historyEnabled: false,
        thumbnailsEnabled: false,
        photoUploadEnabled: true,
      });
      await multi.flushWaitUntil();

      assert.equal(thumbnails.objects.size, 0);
      const exportRow = await db
        .prepare("SELECT has_thumbnail FROM exports WHERE id = 'exp-1'")
        .first<{ has_thumbnail: number }>();
      assert.equal(exportRow?.has_thumbnail, 0);

      // GET /api/me reflects all updated flags.
      const meCtx = createApiContext({ url: "https://threadshot.app/api/me", cookies });
      const meRes = await getMe(meCtx.context);
      assert.equal(meRes.status, 200);
      const meBody = (await meRes.json()) as {
        user: { historyEnabled: boolean; thumbnailsEnabled: boolean; photoUploadEnabled: boolean };
      };
      assert.equal(meBody.user.historyEnabled, false);
      assert.equal(meBody.user.thumbnailsEnabled, false);
      assert.equal(meBody.user.photoUploadEnabled, true);

      // DELETE /api/me deletes the account and clears cookies.
      const delCtx = createApiContext({
        url: "https://threadshot.app/api/me",
        method: "DELETE",
        cookies,
      });
      const delRes = await deleteMe(delCtx.context);
      assert.equal(delRes.status, 200);
      assert.deepEqual(await delRes.json(), { deleted: true });
      assert.equal(await db.prepare("SELECT id FROM users WHERE id = 'u1'").first(), null);
    });
  } finally {
    db.close();
  }
});

test("PUT /api/me/exports/[id]/thumbnail enforces streaming byte cap even with spoofed Content-Length", async () => {
  const db = createTestDb();
  const thumbnails = createFakeR2();
  try {
    await seedUser(db, "u1", { thumbnailsEnabled: true });
    const { cookies } = await seedSession(db, "u1");
    await seedExport(db, "u1", "exp-thumb", { hasThumbnail: false });

    await withWorkerEnv({ DB: db, THUMBNAILS: thumbnails }, async () => {
      // Spoofed small Content-Length with stream exceeding THUMBNAIL_MAX_BYTES -> 413.
      const spoofed = createApiContext({
        url: "https://threadshot.app/api/me/exports/exp-thumb/thumbnail",
        method: "PUT",
        params: { id: "exp-thumb" },
        cookies,
        headers: { "Content-Length": "128" },
        body: streamingBytes(THUMBNAIL_MAX_BYTES + 1024),
      });
      const res413 = await putThumbnail(spoofed.context);
      assert.equal(res413.status, 413);
      assert.equal(thumbnails.objects.size, 0);

      // Valid JPEG succeeds and GET returns it.
      const jpeg = validJpegBytes(256);
      const valid = createApiContext({
        url: "https://threadshot.app/api/me/exports/exp-thumb/thumbnail",
        method: "PUT",
        params: { id: "exp-thumb" },
        cookies,
        headers: { "Content-Length": String(jpeg.byteLength) },
        body: jpeg,
      });
      const ok = await putThumbnail(valid.context);
      assert.equal(ok.status, 200);
      assert.deepEqual(await ok.json(), { saved: true });

      const fetched = await getThumbnail(
        createApiContext({
          url: "https://threadshot.app/api/me/exports/exp-thumb/thumbnail",
          params: { id: "exp-thumb" },
          cookies,
        }).context
      );
      assert.equal(fetched.status, 200);
      assert.equal(fetched.headers.get("Content-Type"), "image/jpeg");
    });
  } finally {
    db.close();
  }
});

test("Share creation, streaming upload cap on PUT /api/me/shares/[id]/image, listing, and deletion", async () => {
  const db = createTestDb();
  const shares = createFakeR2();
  const limits = createFakeKv();
  try {
    await seedUser(db, "u1");
    const { cookies } = await seedSession(db, "u1");

    await withWorkerEnv({ DB: db, SHARES: shares, LIMITS: limits as unknown as KVNamespace }, async () => {
      // Malformed JSON on POST /api/me/shares -> 400.
      const badJson = createApiContext({
        url: "https://threadshot.app/api/me/shares",
        method: "POST",
        cookies,
        body: "{oops",
      });
      assert.equal((await createShare(badJson.context)).status, 400);

      // Create pending share.
      const createCtx = createApiContext({
        url: "https://threadshot.app/api/me/shares",
        method: "POST",
        cookies,
        json: {
          platform: "x",
          sourceUrl: "https://x.com/alice/status/123",
          title: "Alice post",
          altText: "Screenshot of Alice post",
        },
      });
      const created = await createShare(createCtx.context);
      assert.equal(created.status, 201);
      const { id } = (await created.json()) as { id: string };

      // Spoofed small Content-Length with stream exceeding SHARE_MAX_BYTES -> 413.
      const spoofed = createApiContext({
        url: `https://threadshot.app/api/me/shares/${id}/image`,
        method: "PUT",
        params: { id },
        cookies,
        headers: { "Content-Length": "1024" },
        body: streamingBytes(SHARE_MAX_BYTES + 4096, 256 * 1024),
      });
      const res413 = await putShareImage(spoofed.context);
      assert.equal(res413.status, 413);
      assert.equal(shares.objects.has(shareKey(id)), false);

      // Valid PNG upload publishes the share.
      const png = validPngBytes(300, 200);
      const upload = createApiContext({
        url: `https://threadshot.app/api/me/shares/${id}/image`,
        method: "PUT",
        params: { id },
        cookies,
        headers: { "Content-Length": String(png.byteLength) },
        body: png,
      });
      const uploadRes = await putShareImage(upload.context);
      assert.equal(uploadRes.status, 200);
      assert.equal(shares.objects.has(shareKey(id)), true);

      // List returns the live share.
      const listed = await listShares(
        createApiContext({ url: "https://threadshot.app/api/me/shares", cookies }).context
      );
      assert.equal(listed.status, 200);
      const listData = (await listed.json()) as { shares: { id: string }[] };
      assert.equal(listData.shares.length, 1);
      assert.equal(listData.shares[0].id, id);

      // Delete removes it and cleans up R2.
      const delCtx = createApiContext({
        url: "https://threadshot.app/api/me/shares",
        method: "DELETE",
        cookies,
      });
      const delRes = await deleteShares(delCtx.context);
      assert.equal(delRes.status, 200);
      assert.deepEqual(await delRes.json(), { deleted: 1 });
      await delCtx.flushWaitUntil();
      assert.equal(shares.objects.size, 0);
    });
  } finally {
    db.close();
  }
});

test("POST /api/admin/shares/[id] enforces 403/404 requireAdmin semantics and executes admin actions", async () => {
  const db = createTestDb();
  const shares = createFakeR2();
  try {
    await seedUser(db, "admin-1");
    await seedUser(db, "user-1");
    const adminSession = await seedSession(db, "admin-1");
    const userSession = await seedSession(db, "user-1");
    await seedShare(db, "user-1", "eeeeeeee", { status: "live", md5: "aabbccdd" });
    shares.seed("shares/eeeeeeee", validPngBytes());

    await withWorkerEnv({ DB: db, SHARES: shares, ADMIN_USER_IDS: "admin-1" }, async () => {
      // Cross-site -> 403.
      const cross = createApiContext({
        url: "https://threadshot.app/api/admin/shares/eeeeeeee",
        method: "POST",
        params: { id: "eeeeeeee" },
        sameOrigin: false,
        headers: { origin: "https://threadshot.app", "sec-fetch-site": "cross-site" },
        cookies: adminSession.cookies,
        json: { action: "remove" },
      });
      assert.equal((await adminShareAction(cross.context)).status, 403);

      // Unauthenticated -> 404.
      const unauth = createApiContext({
        url: "https://threadshot.app/api/admin/shares/eeeeeeee",
        method: "POST",
        params: { id: "eeeeeeee" },
        json: { action: "remove" },
      });
      assert.equal((await adminShareAction(unauth.context)).status, 404);

      // Non-admin -> 404.
      const nonAdmin = createApiContext({
        url: "https://threadshot.app/api/admin/shares/eeeeeeee",
        method: "POST",
        params: { id: "eeeeeeee" },
        cookies: userSession.cookies,
        json: { action: "remove" },
      });
      assert.equal((await adminShareAction(nonAdmin.context)).status, 404);

      // Malformed JSON from admin -> 400.
      const badJson = createApiContext({
        url: "https://threadshot.app/api/admin/shares/eeeeeeee",
        method: "POST",
        params: { id: "eeeeeeee" },
        cookies: adminSession.cookies,
        body: "{bad",
      });
      assert.equal((await adminShareAction(badJson.context)).status, 400);

      // Valid admin remove -> 200 and removes R2 image + updates D1.
      const ok = createApiContext({
        url: "https://threadshot.app/api/admin/shares/eeeeeeee",
        method: "POST",
        params: { id: "eeeeeeee" },
        cookies: adminSession.cookies,
        json: { action: "remove" },
      });
      const res = await adminShareAction(ok.context);
      assert.equal(res.status, 200);
      assert.equal(shares.objects.has("shares/eeeeeeee"), false);
      const row = await db
        .prepare("SELECT status FROM shares WHERE id = 'eeeeeeee'")
        .first<{ status: string }>();
      assert.equal(row?.status, "removed");
    });
  } finally {
    db.close();
  }
});

import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { afterEach, test } from "node:test";

import type { APIContext } from "astro";

import { checkCredentials } from "../src/lib/credentialRules.ts";
import {
  CredentialsError,
  explainStatus,
  MAX_CACHED_TOKENS,
  parseCredentials,
  redditFetch,
  USER_AGENT,
} from "../src/server/reddit.ts";
import { resolveShareLink } from "../src/server/resolveShare.ts";
import { UpstreamError } from "../src/server/upstream.ts";

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "cloudflare:workers") {
      return { shortCircuit: true, url: "data:text/javascript,export const env = {};" };
    }
    return nextResolve(specifier, context);
  },
});

(globalThis as Record<string, unknown>).__BUILD_VERSION__ = "test";

const { POST: redditPost } = await import("../src/pages/api/reddit.ts");
const { POST: resolvePost } = await import("../src/pages/api/resolve.ts");

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

const trackableResponse = (
  bodyText: string,
  init: ResponseInit = {}
): { response: Response; isCancelled: () => boolean } => {
  let cancelled = false;
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new TextEncoder().encode(bodyText));
    },
    cancel() {
      cancelled = true;
    },
  });
  return {
    response: new Response(stream, init),
    isCancelled: () => cancelled,
  };
};

const apiContext = (
  path: string,
  body: unknown,
  origin = "https://threadshot.app"
): APIContext => {
  const url = new URL(`https://threadshot.app${path}`);
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (origin) {
    headers.Origin = origin;
  }
  const request = new Request(url, {
    method: "POST",
    headers,
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
  return { request, url, clientAddress: "127.0.0.1" } as unknown as APIContext;
};

test("checkCredentials and parseCredentials validate app and installed-app credentials", () => {
  assert.equal(checkCredentials("valid_client_01"), null);
  assert.equal(checkCredentials("valid_client_01", "valid_secret_01"), null);
  assert.match(checkCredentials("short") ?? "", /client ID/i);
  assert.match(checkCredentials("bad id with spaces") ?? "", /client ID/i);
  assert.match(checkCredentials("valid_client_01", "tiny") ?? "", /client secret/i);

  assert.deepEqual(parseCredentials({ clientId: "valid_client_01", clientSecret: "" }), {
    clientId: "valid_client_01",
    clientSecret: undefined,
  });
  assert.deepEqual(
    parseCredentials({ clientId: "valid_client_01", clientSecret: "valid_secret_01" }),
    { clientId: "valid_client_01", clientSecret: "valid_secret_01" }
  );

  assert.throws(() => parseCredentials(null), CredentialsError);
  assert.throws(() => parseCredentials({ clientId: 12345678 }), CredentialsError);
  assert.throws(() => parseCredentials({ clientId: "bad" }), CredentialsError);
  assert.throws(
    () => parseCredentials({ clientId: "valid_client_01", clientSecret: "bad" }),
    CredentialsError
  );
});

test("redditFetch requests OAuth tokens for script and installed apps and reuses cached tokens", async () => {
  const tokenBodies: string[] = [];
  const authHeaders: string[] = [];
  let tokenRequests = 0;

  globalThis.fetch = async (input, init) => {
    const url = String(input);
    const headers = new Headers(init?.headers);
    assert.equal(headers.get("User-Agent"), USER_AGENT);
    if (url.endsWith("/api/v1/access_token")) {
      tokenRequests += 1;
      tokenBodies.push(String(init?.body ?? ""));
      return Response.json({ access_token: `tok_${tokenRequests}`, expires_in: 3600 });
    }
    authHeaders.push(headers.get("Authorization") ?? "");
    return Response.json({ ok: true });
  };

  const scriptCreds = { clientId: "script_app_0001", clientSecret: "script_sec_0001" };
  await redditFetch("/r/pics/comments/abc/.json", scriptCreds);
  await redditFetch("/r/pics/comments/def/.json", scriptCreds);
  assert.equal(tokenRequests, 1);
  assert.equal(tokenBodies[0], "grant_type=client_credentials");
  assert.deepEqual(authHeaders, ["Bearer tok_1", "Bearer tok_1"]);

  const installedCreds = { clientId: "installed_app_01" };
  await redditFetch("/r/pics/comments/ghi/.json", installedCreds);
  assert.equal(tokenRequests, 2);
  assert.match(tokenBodies[1], /installed_client/);
  assert.equal(authHeaders[2], "Bearer tok_2");
});

test("requestToken surfaces CredentialsError and UpstreamError cleanly without SyntaxError", async () => {
  globalThis.fetch = async () => new Response("nope", { status: 401 });
  await assert.rejects(
    redditFetch("/r/pics/comments/a/.json", { clientId: "err_401_client_1" }),
    CredentialsError
  );

  globalThis.fetch = async () => new Response("nope", { status: 403 });
  await assert.rejects(
    redditFetch("/r/pics/comments/a/.json", { clientId: "err_403_client_1" }),
    CredentialsError
  );

  globalThis.fetch = async () => new Response("down", { status: 503 });
  await assert.rejects(
    redditFetch("/r/pics/comments/a/.json", { clientId: "err_503_client_1" }),
    (error: unknown) => error instanceof UpstreamError && error.status === 503
  );

  globalThis.fetch = async () => new Response("<html>not json</html>", { status: 200 });
  await assert.rejects(
    redditFetch("/r/pics/comments/a/.json", { clientId: "err_html_client1" }),
    (error: unknown) => error instanceof UpstreamError && error.status === 502
  );

  globalThis.fetch = async () => new Response("null", { status: 200 });
  await assert.rejects(
    redditFetch("/r/pics/comments/a/.json", { clientId: "err_null_client1" }),
    (error: unknown) => error instanceof UpstreamError && error.status === 502
  );

  globalThis.fetch = async () => Response.json({ error: "invalid_grant" });
  await assert.rejects(
    redditFetch("/r/pics/comments/a/.json", { clientId: "err_grant_client" }),
    (error: unknown) => error instanceof CredentialsError && /invalid_grant/.test(error.message)
  );

  globalThis.fetch = async () => Response.json({});
  await assert.rejects(
    redditFetch("/r/pics/comments/a/.json", { clientId: "err_empty_client" }),
    CredentialsError
  );
});

test("redditFetch cancels the first 401 response body before retrying with a fresh token", async () => {
  let tokenCount = 0;
  let apiCalls = 0;
  let cancelledBeforeRetry = false;
  const first401 = trackableResponse("unauthorized", { status: 401 });

  globalThis.fetch = async (input) => {
    const url = String(input);
    if (url.endsWith("/api/v1/access_token")) {
      tokenCount += 1;
      return Response.json({ access_token: `retry_tok_${tokenCount}`, expires_in: 3600 });
    }
    apiCalls += 1;
    if (apiCalls === 1) {
      return first401.response;
    }
    cancelledBeforeRetry = first401.isCancelled();
    return Response.json({ retried: true });
  };

  const res = await redditFetch("/r/pics/comments/retry/.json", {
    clientId: "retry_client_001",
  });
  assert.equal(res.status, 200);
  assert.equal(tokenCount, 2);
  assert.equal(apiCalls, 2);
  assert.equal(first401.isCancelled(), true);
  assert.equal(cancelledBeforeRetry, true);
});

test("getToken does not evict an unrelated key when refreshing an existing key at capacity", async () => {
  let tokenCalls = 0;
  let failOnceForLastKey = false;
  const cred = (index: number) => ({ clientId: `cap_client_${String(index).padStart(4, "0")}` });

  globalThis.fetch = async (input, init) => {
    const url = String(input);
    if (url.endsWith("/api/v1/access_token")) {
      tokenCalls += 1;
      return Response.json({ access_token: `cap_tok_${tokenCalls}`, expires_in: 3600 });
    }
    const auth = new Headers(init?.headers).get("Authorization");
    if (failOnceForLastKey && auth === `Bearer cap_tok_${MAX_CACHED_TOKENS}`) {
      failOnceForLastKey = false;
      return new Response("expired", { status: 401 });
    }
    return Response.json({ ok: true });
  };

  // Fill the cache with MAX_CACHED_TOKENS unique keys so cred(0) is the oldest entry.
  for (let i = 0; i < MAX_CACHED_TOKENS; i += 1) {
    await redditFetch("/r/pics/comments/fill/.json", cred(i));
  }
  assert.equal(tokenCalls, MAX_CACHED_TOKENS);

  // Refresh the newest existing key via a 401 retry: cred(0) must NOT be evicted.
  failOnceForLastKey = true;
  await redditFetch("/r/pics/comments/refresh/.json", cred(MAX_CACHED_TOKENS - 1));
  assert.equal(tokenCalls, MAX_CACHED_TOKENS + 1);

  await redditFetch("/r/pics/comments/check0/.json", cred(0));
  assert.equal(tokenCalls, MAX_CACHED_TOKENS + 1);

  // Inserting a brand-new key at capacity MUST evict cred(0).
  await redditFetch("/r/pics/comments/overflow/.json", cred(MAX_CACHED_TOKENS));
  assert.equal(tokenCalls, MAX_CACHED_TOKENS + 2);

  await redditFetch("/r/pics/comments/recheck0/.json", cred(0));
  assert.equal(tokenCalls, MAX_CACHED_TOKENS + 3);
});

test("explainStatus formats user-facing messages for Reddit HTTP errors", () => {
  assert.match(explainStatus(401), /refused.*401/i);
  assert.match(explainStatus(403), /refused.*403/i);
  assert.match(explainStatus(404), /could not find/i);
  assert.match(explainStatus(429), /rate limiting/i);
  assert.equal(explainStatus(503), "Reddit returned 503.");
});

test("resolveShareLink parses redirects, cancels bodies, handles malformed Location, and surfaces upstream errors", async () => {
  const creds = { clientId: "share_client_001" };
  let nextResponse: () => { response: Response; isCancelled: () => boolean };

  globalThis.fetch = async (input) => {
    if (String(input).endsWith("/api/v1/access_token")) {
      return Response.json({ access_token: "share_tok", expires_in: 3600 });
    }
    return nextResponse().response;
  };

  // Post-only redirect
  let tracked = trackableResponse("redirect", {
    status: 302,
    headers: { Location: "https://www.reddit.com/r/pics/comments/abc123/my_post/" },
  });
  nextResponse = () => tracked;
  assert.deepEqual(await resolveShareLink("pics", "code1", creds), {
    sub: "pics",
    postId: "abc123",
    commentId: null,
  });
  assert.equal(tracked.isCancelled(), true);

  // Relative post + comment redirect
  tracked = trackableResponse("redirect", {
    status: 301,
    headers: { Location: "/r/AskReddit/comments/xyz789/title/comm456?share_id=1" },
  });
  nextResponse = () => tracked;
  assert.deepEqual(await resolveShareLink("AskReddit", "code2", creds), {
    sub: "AskReddit",
    postId: "xyz789",
    commentId: "comm456",
  });
  assert.equal(tracked.isCancelled(), true);

  // Malformed Location header returns null without throwing TypeError
  tracked = trackableResponse("bad loc", {
    status: 302,
    headers: { Location: "http://[::1" },
  });
  nextResponse = () => tracked;
  assert.equal(await resolveShareLink("pics", "code3", creds), null);
  assert.equal(tracked.isCancelled(), true);

  // Missing or non-matching Location returns null
  tracked = trackableResponse("no loc", { status: 200 });
  nextResponse = () => tracked;
  assert.equal(await resolveShareLink("pics", "code4", creds), null);
  assert.equal(tracked.isCancelled(), true);

  tracked = trackableResponse("other", {
    status: 302,
    headers: { Location: "https://www.reddit.com/r/pics/" },
  });
  nextResponse = () => tracked;
  assert.equal(await resolveShareLink("pics", "code5", creds), null);
  assert.equal(tracked.isCancelled(), true);

  // 404 returns null
  tracked = trackableResponse("not found", { status: 404 });
  nextResponse = () => tracked;
  assert.equal(await resolveShareLink("pics", "code6", creds), null);
  assert.equal(tracked.isCancelled(), true);

  // Upstream 401, 403, 429, 500, 503 throw UpstreamError with explainStatus message and cancel body
  for (const status of [401, 403, 429, 500, 503]) {
    const errTrack = trackableResponse("err", { status });
    nextResponse = () => errTrack;
    await assert.rejects(
      resolveShareLink("pics", `code_${status}`, creds),
      (error: unknown) =>
        error instanceof UpstreamError &&
        error.status === 502 &&
        error.message === explainStatus(status)
    );
    assert.equal(errTrack.isCancelled(), true);
  }
});

test("POST /api/reddit rejects non-string parameters and returns safe error responses", async () => {
  const credentials = { clientId: "route_client_001" };

  // Non-string sub, postId, commentId, sort must return 400
  const invalidPayloads = [
    { sub: ["pics"], postId: "abc", credentials },
    { sub: 123, postId: "abc", credentials },
    { sub: "pics", postId: ["abc"], credentials },
    { sub: "pics", postId: 456, credentials },
    { sub: "pics", postId: "abc", commentId: ["c1"], credentials },
    { sub: "pics", postId: "abc", commentId: 789, credentials },
    { sub: "pics", postId: "abc", sort: ["top"], credentials },
    { sub: "pics", postId: "abc", sort: "invalid", credentials },
  ];
  for (const payload of invalidPayloads) {
    const res = await redditPost(apiContext("/api/reddit", payload));
    assert.equal(res.status, 400);
  }

  // Cross-site request rejected with 403
  const crossOrigin = await redditPost(
    apiContext("/api/reddit", { sub: "pics", postId: "abc", credentials }, "https://evil.example")
  );
  assert.equal(crossOrigin.status, 403);

  // Invalid credentials return 401 with code: "credentials"
  const badCreds = await redditPost(
    apiContext("/api/reddit", { sub: "pics", postId: "abc", credentials: { clientId: "bad" } })
  );
  assert.equal(badCreds.status, 401);
  assert.equal(((await badCreds.json()) as { code?: string }).code, "credentials");

  // Unexpected internal fetch error returns 502 with safe message (does not leak raw error string)
  globalThis.fetch = async () => {
    throw new TypeError("INTERNAL_SOCKET_DETAIL_DO_NOT_LEAK");
  };
  const internalFail = await redditPost(
    apiContext("/api/reddit", { sub: "pics", postId: "abc", credentials: { clientId: "route_fail_00001" } })
  );
  assert.equal(internalFail.status, 502);
  const failBody = (await internalFail.json()) as { error: string };
  assert.doesNotMatch(failBody.error, /INTERNAL_SOCKET_DETAIL_DO_NOT_LEAK/);

  // Valid request returns upstream JSON
  globalThis.fetch = async (input) => {
    if (String(input).endsWith("/api/v1/access_token")) {
      return Response.json({ access_token: "route_tok", expires_in: 3600 });
    }
    return Response.json([{ kind: "Listing" }]);
  };
  const okRes = await redditPost(
    apiContext("/api/reddit", { sub: "pics", postId: "abc", commentId: "c1", sort: "top", credentials })
  );
  assert.equal(okRes.status, 200);
  assert.deepEqual(await okRes.json(), [{ kind: "Listing" }]);
});

test("POST /api/resolve rejects non-string parameters and surfaces upstream errors as 502", async () => {
  const credentials = { clientId: "resolve_client_1" };

  for (const payload of [
    { sub: ["pics"], code: "abc", credentials },
    { sub: 123, code: "abc", credentials },
    { sub: "pics", code: ["abc"], credentials },
    { sub: "pics", code: 456, credentials },
  ]) {
    const res = await resolvePost(apiContext("/api/resolve", payload));
    assert.equal(res.status, 400);
  }

  // Upstream 429 returns 502 with explainStatus message instead of 404
  globalThis.fetch = async (input) => {
    if (String(input).endsWith("/api/v1/access_token")) {
      return Response.json({ access_token: "resolve_tok", expires_in: 3600 });
    }
    return new Response("too many", { status: 429 });
  };
  const rateLimited = await resolvePost(
    apiContext("/api/resolve", { sub: "pics", code: "abc123", credentials })
  );
  assert.equal(rateLimited.status, 502);
  assert.deepEqual(await rateLimited.json(), { error: explainStatus(429) });

  // Upstream 404 returns 404
  globalThis.fetch = async (input) => {
    if (String(input).endsWith("/api/v1/access_token")) {
      return Response.json({ access_token: "resolve_tok", expires_in: 3600 });
    }
    return new Response("missing", { status: 404 });
  };
  const notFound = await resolvePost(
    apiContext("/api/resolve", { sub: "pics", code: "abc123", credentials })
  );
  assert.equal(notFound.status, 404);

  // Valid redirect returns 200 with resolved IDs
  globalThis.fetch = async (input) => {
    if (String(input).endsWith("/api/v1/access_token")) {
      return Response.json({ access_token: "resolve_tok", expires_in: 3600 });
    }
    return new Response("", {
      status: 302,
      headers: { Location: "https://www.reddit.com/r/pics/comments/post9/title/comm9/" },
    });
  };
  const resolved = await resolvePost(
    apiContext("/api/resolve", { sub: "pics", code: "abc123", credentials })
  );
  assert.equal(resolved.status, 200);
  assert.deepEqual(await resolved.json(), { sub: "pics", postId: "post9", commentId: "comm9" });
});

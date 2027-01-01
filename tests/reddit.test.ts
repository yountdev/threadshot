import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { afterEach, beforeEach, test } from "node:test";
import type { APIContext } from "astro";

// Mock cloudflare:workers before importing modules that transitively load edge.ts / stats.ts.
const cfEnv: Record<string, unknown> = {};
(globalThis as Record<string, unknown>).__cfTestEnv = cfEnv;
(globalThis as Record<string, unknown>).__BUILD_VERSION__ = "test-build";

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "cloudflare:workers") {
      return {
        url: "data:text/javascript,export const env = globalThis.__cfTestEnv;",
        shortCircuit: true,
      };
    }
    return nextResolve(specifier, context);
  },
});

import {
  applyUserIcons,
  authorIds,
  fetchRedditData,
  fetchUserIcons,
  isAccountId,
  isRawThread,
  isUserIcons,
  loadSampleData,
  parseThread,
  RedditRequestError,
  type RawThread,
} from "../src/lib/redditData.ts";
import {
  MAX_COMMENT_DEPTH,
  parseComments,
  parseFlair,
  parseSubmission,
} from "../src/lib/redditParse.ts";
import { sanitizeHtml, setSanitizerForTest } from "../src/lib/sanitizeHtml.ts";
import { trimRedditThread } from "../src/server/redditTrim.ts";
import {
  CredentialsError,
  explainStatus,
  parseCredentials,
  redditFetch,
} from "../src/server/reddit.ts";
import { resolveShareLink } from "../src/server/resolveShare.ts";
import { UpstreamError } from "../src/server/upstream.ts";
import type { ListedRawComment, RawSubmission } from "../src/types/reddit.ts";

const { redditRoute, reply } = await import("../src/server/redditRoute.ts");
const { POST: redditPost } = await import("../src/pages/api/reddit.ts");
const { POST: usersPost } = await import("../src/pages/api/users.ts");
const { POST: resolvePost } = await import("../src/pages/api/resolve.ts");

const realFetch = globalThis.fetch;

beforeEach(() => {
  setSanitizerForTest((html) => html.replace(/<script[\s\S]*?<\/script>/gi, ""));
  for (const key of Object.keys(cfEnv)) {
    delete cfEnv[key];
  }
});

afterEach(() => {
  globalThis.fetch = realFetch;
  setSanitizerForTest(null);
});

const validCreds = { clientId: "abcdefghijklmn", clientSecret: "secret_1234567890" };

const makeSubmission = (overrides: Record<string, unknown> = {}): RawSubmission =>
  ({
    id: "abc123",
    name: "t3_abc123",
    subreddit: "woodworking",
    subreddit_name_prefixed: "r/woodworking",
    title: "Test post",
    author: "alice",
    author_fullname: "t2_alice1",
    permalink: "/r/woodworking/comments/abc123/test_post/",
    domain: "self.woodworking",
    url: "https://www.reddit.com/r/woodworking/comments/abc123/test_post/",
    created_utc: 1700000000,
    score: 42,
    num_comments: 3,
    stickied: false,
    is_self: true,
    is_video: false,
    is_gallery: false,
    selftext_html: "<p>Hello world</p>",
    all_awardings: [{ name: "gold", count: 2, resized_icons: [], resized_static_icons: [] }],
    ...overrides,
  }) as RawSubmission;

const makeComment = (overrides: Record<string, unknown> = {}): ListedRawComment =>
  ({
    kind: "t1",
    data: {
      id: "c1",
      name: "t1_c1",
      subreddit: "woodworking",
      author: "bob",
      author_fullname: "t2_bob1",
      permalink: "/r/woodworking/comments/abc123/test_post/c1/",
      created_utc: 1700000100,
      score: 10,
      stickied: false,
      is_submitter: false,
      body_html: "<p>Nice</p>",
      all_awardings: [],
      replies: "",
      ...overrides,
    },
  }) as ListedRawComment;

const makeRawThread = (
  submissionOverrides: Record<string, unknown> = {},
  comments: ListedRawComment[] = [makeComment()]
): RawThread => [
  {
    kind: "Listing",
    data: {
      modhash: "",
      children: [{ kind: "t3", data: makeSubmission(submissionOverrides) }],
    },
  },
  {
    kind: "Listing",
    data: {
      modhash: "",
      children: comments,
    },
  },
];

const makeApiContext = (
  body: string | Record<string, unknown>,
  options: { origin?: string; host?: string; path?: string } = {}
): APIContext => {
  const host = options.host ?? "https://threadshot.app";
  const path = options.path ?? "/api/reddit";
  const url = new URL(path, host);
  const headers = new Headers({ "Content-Type": "application/json" });
  if (options.origin !== undefined) {
    headers.set("Origin", options.origin);
  } else {
    headers.set("Origin", host);
  }
  const request = new Request(url, {
    method: "POST",
    headers,
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
  return {
    request,
    url,
    clientAddress: "203.0.113.10",
  } as unknown as APIContext;
};

// --- redditParse.ts ---

test("parseSubmission handles missing all_awardings and strips extraneous fields", () => {
  const raw = makeSubmission({
    all_awardings: undefined,
    extra_unused_field: "should-not-leak",
    mod_reports: ["secret"],
  });
  const parsed = parseSubmission(raw);
  assert.equal(parsed.awardCount, 0);
  assert.equal(parsed.linkType, "self");
  assert.equal("extra_unused_field" in parsed, false);
  assert.equal("mod_reports" in parsed, false);
});

test("parseFlair preserves colorless flairs, plain-text fallbacks, and HTTPS-only icons", () => {
  assert.deepEqual(
    parseFlair([{ "e": "text", "t": "Discussion" }], "dark", ""),
    { img: undefined, text: "Discussion", textColor: "dark", backgroundColor: undefined }
  );
  assert.deepEqual(
    parseFlair([], "", "", "Plain Flair"),
    { img: undefined, text: "Plain Flair", textColor: undefined, backgroundColor: undefined }
  );
  assert.deepEqual(
    parseFlair([{ "e": "emoji", "u": "http://insecure.example/a.png" }, { "e": "text", "t": "Safe" }]),
    { img: undefined, text: "Safe", textColor: undefined, backgroundColor: undefined }
  );
  assert.deepEqual(
    parseFlair([{ "e": "emoji", "u": "https://emoji.redditmedia.com/abc" }]),
    {
      img: "https://emoji.redditmedia.com/abc",
      text: "",
      textColor: undefined,
      backgroundColor: undefined,
    }
  );
  assert.equal(parseFlair([], "", "", "   "), undefined);
});

test("parseSubmission renders flairs with empty background color and plain-text fallbacks", () => {
  const parsed = parseSubmission(
    makeSubmission({
      link_flair_richtext: [],
      link_flair_text: "Question",
      link_flair_background_color: "",
      link_flair_text_color: "dark",
      author_flair_richtext: [{ "e": "text", "t": "Verified" }],
      author_flair_background_color: "",
      author_flair_text_color: "",
    })
  );
  assert.deepEqual(parsed.flair, {
    img: undefined,
    text: "Question",
    textColor: "dark",
    backgroundColor: undefined,
  });
  assert.deepEqual(parsed.userFlair, {
    img: undefined,
    text: "Verified",
    textColor: undefined,
    backgroundColor: undefined,
  });
});

test("parseComments guards against replies: {}, missing all_awardings, and deep reply chains", () => {
  const malformed = makeComment({
    all_awardings: undefined,
    replies: {},
    extra_comment_field: "drop-me",
  });
  const parsed = parseComments([
    malformed,
    { kind: "more", data: { id: "m1", name: "m1", count: 5, parent_id: "t3_1", depth: 0, children: [] } },
  ]);
  assert.equal(parsed.length, 1);
  assert.equal(parsed[0].awardCount, 0);
  assert.deepEqual(parsed[0].replyTree, []);
  assert.equal("extra_comment_field" in parsed[0], false);

  // Build a reply chain deeper than MAX_COMMENT_DEPTH
  let deepest: ListedRawComment = makeComment({ id: "leaf" });
  for (let i = 0; i < MAX_COMMENT_DEPTH + 10; i += 1) {
    deepest = makeComment({
      id: `d${i}`,
      replies: { kind: "Listing", data: { modhash: "", children: [deepest] } },
    });
  }
  const tree = parseComments([deepest]);
  let depth = 0;
  let current = tree[0];
  while (current?.replyTree.length) {
    depth += 1;
    current = current.replyTree[0] as typeof current;
  }
  assert.equal(depth, MAX_COMMENT_DEPTH - 1);
});

// --- redditTrim.ts ---

test("trimRedditThread projects required fields, strips bloat, and reduces large payload size", () => {
  const bloat = "x".repeat(2000);
  const comments: ListedRawComment[] = Array.from({ length: 40 }, (_, index) =>
    makeComment({
      id: `c${index}`,
      author: `user${index}`,
      author_fullname: `t2_u${index}`,
      all_awardings: [
        {
          name: "Award",
          count: 3,
          resized_icons: [{ url: `https://i.redd.it/${bloat}`, width: 16, height: 16 }],
          resized_static_icons: [],
        },
      ],
      mod_reports: [bloat],
      gildings: { gid_1: 1, extra: bloat },
      treatment_tags: [bloat],
    })
  );
  const raw = makeRawThread(
    {
      sr_detail: {
        community_icon: "https://styles.redditmedia.com/icon.png",
        icon_img: "",
        public_description: bloat,
        banner_img: bloat,
      },
      preview: {
        images: [
          {
            source: { url: "https://preview.redd.it/src.jpg", width: 1200, height: 800 },
            resolutions: Array.from({ length: 6 }, () => ({ url: bloat, width: 100, height: 100 })),
            variants: { mp4: { source: { url: "https://preview.redd.it/src.mp4", width: 1200, height: 800 } } },
          },
        ],
      },
      media_metadata: {
        img1: { "s": { "u": "https://i.redd.it/img1.jpg" }, "p": [{ "u": bloat }] },
      },
      gallery_data: { items: [{ media_id: "img1", id: 999 }] },
      selftext: bloat,
      mod_note: bloat,
    },
    comments
  );

  const rawBytes = Buffer.byteLength(JSON.stringify(raw), "utf8");
  const trimmed = trimRedditThread(raw);
  assert.ok(trimmed);
  assert.equal(isRawThread(trimmed), true);
  const trimmedBytes = Buffer.byteLength(JSON.stringify(trimmed), "utf8");
  assert.ok(
    trimmedBytes < rawBytes * 0.25,
    `Expected >75% payload reduction: raw=${rawBytes} trimmed=${trimmedBytes}`
  );

  const [parsedSub, parsedComments] = parseThread(trimmed);
  assert.equal(parsedSub.subredditIcon, "https://styles.redditmedia.com/icon.png");
  assert.equal(parsedSub.preview?.images?.[0]?.source?.url, "https://preview.redd.it/src.jpg");
  assert.equal(parsedSub.media_metadata?.img1?.s?.u, "https://i.redd.it/img1.jpg");
  assert.equal(parsedComments.length, 40);
  assert.equal(parsedComments[0].type === "comment" && parsedComments[0].awardCount, 3);

  assert.equal(trimRedditThread(null), null);
  assert.equal(trimRedditThread([{ kind: "Listing", data: { children: [{ kind: "t3" }] } }, { kind: "Listing", data: { children: [] } }]), null);
});

// --- redditData.ts ---

test("isRawThread checks t3.data and isUserIcons checks https URLs", () => {
  assert.equal(isRawThread(makeRawThread()), true);
  assert.equal(
    isRawThread([
      { kind: "Listing", data: { children: [{ kind: "t3" }] } },
      { kind: "Listing", data: { children: [] } },
    ]),
    false
  );
  assert.equal(
    isRawThread([
      { kind: "Listing", data: { children: [{ kind: "t3", data: null }] } },
      { kind: "Listing", data: { children: [] } },
    ]),
    false
  );
  assert.equal(isRawThread("not-an-array"), false);

  assert.equal(isUserIcons({ t2_abc: "https://styles.redditmedia.com/a.png" }), true);
  assert.equal(isUserIcons({ t2_abc: "http://insecure.example/a.png" }), false);
  assert.equal(isUserIcons(["https://a.com"]), false);
  assert.equal(isAccountId("t2_abc123"), true);
  assert.equal(isAccountId("bad_id"), false);
});

test("parseThread sorts comments while keeping stickied comments first and sanitizes HTML lazily", async () => {
  const thread = makeRawThread(
    { selftext_html: "<p>Body</p><script>alert(1)</script>" },
    [
      makeComment({ id: "low", score: 5, created_utc: 100, controversiality: 0, body_html: "<p>low</p><script>x</script>" }),
      makeComment({ id: "high", score: 50, created_utc: 300, controversiality: 1 }),
      makeComment({ id: "pin", score: 1, created_utc: 200, stickied: true }),
    ]
  );

  const [sub, topComments] = parseThread(thread, "top", { t2_bob1: "https://i.redd.it/bob.png" });
  assert.equal(sanitizeHtml(sub.selftext_html ?? ""), "<p>Body</p>");
  assert.deepEqual(
    topComments.map((comment) => comment.id),
    ["pin", "high", "low"]
  );
  assert.equal(topComments[0].type === "comment" && topComments[0].authorIcon, "https://i.redd.it/bob.png");
  assert.equal(topComments[2].type === "comment" && sanitizeHtml(topComments[2].body_html), "<p>low</p>");

  const [, oldComments] = parseThread(thread, "old");
  assert.deepEqual(
    oldComments.map((comment) => comment.id),
    ["pin", "low", "high"]
  );

  const [, controversialComments] = parseThread(thread, "controversial");
  assert.deepEqual(
    controversialComments.map((comment) => comment.id),
    ["pin", "high", "low"]
  );

  const [sampleSub, sampleComments] = await loadSampleData("top");
  assert.equal(sampleSub.subredditIcon, "/sample/woodworking.svg");
  assert.ok(sampleComments.length > 0);
});

test("authorIds filters out invalid author_fullname values and applyUserIcons attaches avatars", () => {
  const thread = makeRawThread(
    { author_fullname: "invalid_author" },
    [
      makeComment({ id: "c1", author_fullname: "t2_valid1" }),
      makeComment({ id: "c2", author_fullname: "not_t2" }),
      makeComment({ id: "c3", author_fullname: "t2_valid2" }),
    ]
  );
  assert.deepEqual(authorIds(thread), ["t2_valid1", "t2_valid2"]);

  const [, comments] = parseThread(thread);
  const withIcons = applyUserIcons(comments, { t2_valid1: "https://i.redd.it/v1.png" });
  assert.equal(withIcons[0].type === "comment" && withIcons[0].authorIcon, "https://i.redd.it/v1.png");
  assert.equal(withIcons[1].type === "comment" && withIcons[1].authorIcon, undefined);
});

test("fetchRedditData calls /api/reddit without /api/users, validates payload, and caches share resolution", async () => {
  const calls: string[] = [];
  globalThis.fetch = async (input) => {
    const url = String(input);
    calls.push(url);
    if (url === "/api/resolve") {
      return Response.json({ postId: "resolved1", commentId: "c9" });
    }
    if (url === "/api/reddit") {
      return Response.json(makeRawThread({ id: "resolved1" }));
    }
    throw new Error(`Unexpected fetch: ${url}`);
  };

  const [sub] = await fetchRedditData(
    { subreddit: "woodworking", postId: null, commentId: null, shareCode: "shareXYZ" },
    "top",
    validCreds
  );
  assert.equal(sub.id, "resolved1");
  assert.deepEqual(calls, ["/api/resolve", "/api/reddit"]);

  // Second call with the same shareCode reuses the cached resolution
  await fetchRedditData(
    { subreddit: "woodworking", postId: null, commentId: null, shareCode: "shareXYZ" },
    "best",
    validCreds
  );
  assert.deepEqual(calls, ["/api/resolve", "/api/reddit", "/api/reddit"]);

  // Missing postId and shareCode throws RedditRequestError
  await assert.rejects(
    () =>
      fetchRedditData(
        { subreddit: "woodworking", postId: null, commentId: null, shareCode: null },
        "best",
        validCreds
      ),
    RedditRequestError
  );

  // Malformed /api/reddit payload throws RedditRequestError
  globalThis.fetch = async () =>
    Response.json([
      { kind: "Listing", data: { children: [{ kind: "t3" }] } },
      { kind: "Listing", data: { children: [] } },
    ]);
  await assert.rejects(
    () =>
      fetchRedditData(
        { subreddit: "woodworking", postId: "p1", commentId: null, shareCode: null },
        "best",
        validCreds
      ),
    (err: unknown) =>
      err instanceof RedditRequestError && err.message.includes("can't read")
  );

  // Server error preserves error code
  globalThis.fetch = async () =>
    Response.json({ error: "Bad key", code: "credentials" }, { status: 401 });
  await assert.rejects(
    () =>
      fetchRedditData(
        { subreddit: "woodworking", postId: "p1", commentId: null, shareCode: null },
        "best",
        validCreds
      ),
    (err: unknown) => err instanceof RedditRequestError && err.code === "credentials"
  );
});

test("fetchUserIcons filters invalid IDs and skips network when none are valid", async () => {
  let called = 0;
  globalThis.fetch = async (_input, init) => {
    called += 1;
    const body = JSON.parse(String(init?.body)) as { ids: string[] };
    assert.deepEqual(body.ids, ["t2_abc"]);
    return Response.json({ t2_abc: "https://styles.redditmedia.com/abc.png" });
  };

  assert.deepEqual(await fetchUserIcons(["bad", "also-bad"], validCreds), {});
  assert.equal(called, 0);

  const icons = await fetchUserIcons(["t2_abc", "bad", "t2_abc"], validCreds);
  assert.equal(called, 1);
  assert.deepEqual(icons, { t2_abc: "https://styles.redditmedia.com/abc.png" });
});

// --- server/reddit.ts & server/resolveShare.ts ---

test("parseCredentials validates client ID and secret formats", () => {
  assert.deepEqual(parseCredentials(validCreds), validCreds);
  assert.deepEqual(parseCredentials({ clientId: "abcdefghijklmn", clientSecret: "" }), {
    clientId: "abcdefghijklmn",
    clientSecret: undefined,
  });
  assert.throws(() => parseCredentials(null), CredentialsError);
  assert.throws(() => parseCredentials({ clientId: "short" }), CredentialsError);
});

test("explainStatus returns actionable messages for 401/403, 404, 429, and 5xx", () => {
  assert.match(explainStatus(403), /refused/);
  assert.match(explainStatus(404), /could not find/);
  assert.match(explainStatus(429), /rate limiting/);
  assert.equal(explainStatus(503), "Reddit returned 503.");
});

test("redditFetch exchanges OAuth token, caches it, and retries once on 401", async () => {
  let tokenRequests = 0;
  let apiCalls = 0;
  const creds = { clientId: "cachetestclient1", clientSecret: "secret_abcdef1234" };

  globalThis.fetch = async (input) => {
    const url = String(input);
    if (url.includes("/api/v1/access_token")) {
      tokenRequests += 1;
      return Response.json({ access_token: `tok_${tokenRequests}`, expires_in: 3600 });
    }
    apiCalls += 1;
    if (apiCalls === 2) {
      return new Response("", { status: 401 });
    }
    return Response.json({ ok: true });
  };

  const first = await redditFetch("/r/test/comments/1/.json", creds);
  assert.equal(first.status, 200);
  assert.equal(tokenRequests, 1);

  // Second call gets 401, refreshes token, and retries
  const second = await redditFetch("/r/test/comments/2/.json", creds);
  assert.equal(second.status, 200);
  assert.equal(tokenRequests, 2);
  assert.equal(apiCalls, 3);
});

test("redditFetch handles installed-app login and login failures", async () => {
  const installedCreds = { clientId: "installedclient1" };
  globalThis.fetch = async (input, init) => {
    const url = String(input);
    if (url.includes("/api/v1/access_token")) {
      assert.match(String(init?.body), /installed_client/);
      return Response.json({ access_token: "inst_tok", expires_in: 3600 });
    }
    return Response.json({ ok: true });
  };
  const res = await redditFetch("/r/test/comments/1/.json", installedCreds);
  assert.equal(res.status, 200);

  globalThis.fetch = async () => new Response("", { status: 401 });
  await assert.rejects(
    () => redditFetch("/r/test/comments/1/.json", { clientId: "badcredsclient01" }),
    CredentialsError
  );

  globalThis.fetch = async () => new Response("", { status: 503 });
  await assert.rejects(
    () => redditFetch("/r/test/comments/1/.json", { clientId: "badcredsclient02" }),
    (err: unknown) => err instanceof UpstreamError && err.status === 503
  );

  globalThis.fetch = async () => Response.json({ error: "invalid_grant" });
  await assert.rejects(
    () => redditFetch("/r/test/comments/1/.json", { clientId: "badcredsclient03" }),
    CredentialsError
  );
});

test("resolveShareLink parses redirects and throws UpstreamError on 429 and 5xx", async () => {
  const creds = { clientId: "sharelinkclient1", clientSecret: "secret_share12345" };
  let upstreamResponse: Response = new Response("", {
    status: 302,
    headers: { Location: "/r/pics/comments/xyz99/my_title/com12/" },
  });

  globalThis.fetch = async (input) => {
    if (String(input).includes("/api/v1/access_token")) {
      return Response.json({ access_token: "share_tok", expires_in: 3600 });
    }
    return upstreamResponse;
  };

  assert.deepEqual(await resolveShareLink("pics", "abc", creds), {
    sub: "pics",
    postId: "xyz99",
    commentId: "com12",
  });

  upstreamResponse = new Response("", { status: 404 });
  assert.equal(await resolveShareLink("pics", "missing", creds), null);

  upstreamResponse = new Response("", { status: 429 });
  await assert.rejects(
    () => resolveShareLink("pics", "limited", creds),
    (err: unknown) => err instanceof UpstreamError && err.status === 429
  );

  upstreamResponse = new Response("", { status: 502 });
  await assert.rejects(
    () => resolveShareLink("pics", "down", creds),
    (err: unknown) => err instanceof UpstreamError && err.status === 502
  );
});

// --- server/redditRoute.ts & API routes ---

test("redditRoute enforces same-origin, rate limit, body limit, JSON validation, and error mapping", async () => {
  const route = redditRoute(
    (body) => (typeof body.id === "string" ? body.id : null),
    async (id) => {
      if (id === "rate") {
        throw new UpstreamError(429, "rate limited");
      }
      if (id === "down") {
        throw new UpstreamError(503, "down");
      }
      if (id === "boom") {
        throw new Error("unexpected");
      }
      return reply({ ok: id });
    }
  );

  // Cross-site 403
  const cross = await route(makeApiContext({ id: "1" }, { origin: "https://evil.example" }));
  assert.equal(cross.status, 403);

  // Rate limit 429
  cfEnv.REDDIT_API_LIMIT = { limit: async () => ({ success: false }) };
  const limited = await route(makeApiContext({ id: "1", credentials: validCreds }));
  assert.equal(limited.status, 429);
  assert.equal(limited.headers.get("Retry-After"), "60");
  delete cfEnv.REDDIT_API_LIMIT;

  // Body too large 413
  const huge = await route(makeApiContext("a".repeat(70 * 1024)));
  assert.equal(huge.status, 413);

  // Invalid JSON / non-object body -> 400
  assert.equal((await route(makeApiContext("{not-json"))).status, 400);
  assert.equal((await route(makeApiContext("[]"))).status, 400);

  // Invalid parameters -> 400
  assert.equal((await route(makeApiContext({ credentials: validCreds }))).status, 400);

  // Missing credentials -> 401 with code: "credentials"
  const unauth = await route(makeApiContext({ id: "1" }));
  assert.equal(unauth.status, 401);
  assert.equal(((await unauth.json()) as { code?: string }).code, "credentials");

  // UpstreamError 429 -> 429 with explainStatus message
  const up429 = await route(makeApiContext({ id: "rate", credentials: validCreds }));
  assert.equal(up429.status, 429);
  assert.match(((await up429.json()) as { error: string }).error, /rate limiting/);

  // UpstreamError 503 -> 502 with explainStatus message
  const up503 = await route(makeApiContext({ id: "down", credentials: validCreds }));
  assert.equal(up503.status, 502);
  assert.equal(((await up503.json()) as { error: string }).error, "Reddit returned 503.");

  // Generic error -> 502
  const boom = await route(makeApiContext({ id: "boom", credentials: validCreds }));
  assert.equal(boom.status, 502);
});

test("/api/users filters invalid author IDs instead of failing the whole batch", async () => {
  const creds = { clientId: "usersrouteclient1", clientSecret: "secret_users12345" };
  let requestedPath = "";
  globalThis.fetch = async (input) => {
    const url = String(input);
    if (url.includes("/api/v1/access_token")) {
      return Response.json({ access_token: "users_tok", expires_in: 3600 });
    }
    requestedPath = url;
    return Response.json({
      t2_good1: { profile_img: "https://styles.redditmedia.com/good1.png?a=1&amp;b=2" },
    });
  };

  const res = await usersPost(
    makeApiContext(
      { ids: ["t2_good1", "invalid-id", "t2_good1"], credentials: creds },
      { path: "/api/users" }
    )
  );
  assert.equal(res.status, 200);
  assert.match(requestedPath, /ids=t2_good1$/);
  assert.deepEqual(await res.json(), {
    t2_good1: "https://styles.redditmedia.com/good1.png?a=1&b=2",
  });
});

test("/api/reddit applies safe bounds when commentId is absent and returns trimmed payload", async () => {
  const creds = { clientId: "redditrouteclient1", clientSecret: "secret_reddit1234" };
  const requestedUrls: string[] = [];
  globalThis.fetch = async (input) => {
    const url = String(input);
    if (url.includes("/api/v1/access_token")) {
      return Response.json({ access_token: "reddit_tok", expires_in: 3600 });
    }
    requestedUrls.push(url);
    return Response.json(makeRawThread({ extra_server_field: "strip-me" }));
  };

  const res = await redditPost(
    makeApiContext(
      { sub: "woodworking", postId: "abc123", sort: "top", credentials: creds },
      { path: "/api/reddit" }
    )
  );
  assert.equal(res.status, 200);
  assert.match(requestedUrls[0], /limit=100&depth=8/);
  const body = (await res.json()) as RawThread;
  assert.equal(isRawThread(body), true);
  assert.equal("extra_server_field" in body[0].data.children[0].data, false);

  // With commentId, preserves context=10000
  const permalinkRes = await redditPost(
    makeApiContext(
      { sub: "woodworking", postId: "abc123", commentId: "c1", sort: "top", credentials: creds },
      { path: "/api/reddit" }
    )
  );
  assert.equal(permalinkRes.status, 200);
  assert.match(requestedUrls[1], /context=10000/);
});

test("/api/resolve surfaces upstream 429 and 5xx instead of 404", async () => {
  const creds = { clientId: "resolverouteclient", clientSecret: "secret_resolve123" };
  let upstreamStatus = 429;
  globalThis.fetch = async (input) => {
    if (String(input).includes("/api/v1/access_token")) {
      return Response.json({ access_token: "res_tok", expires_in: 3600 });
    }
    return new Response("", { status: upstreamStatus });
  };

  const r429 = await resolvePost(
    makeApiContext({ sub: "pics", code: "abc", credentials: creds }, { path: "/api/resolve" })
  );
  assert.equal(r429.status, 429);

  upstreamStatus = 503;
  const r503 = await resolvePost(
    makeApiContext({ sub: "pics", code: "abc", credentials: creds }, { path: "/api/resolve" })
  );
  assert.equal(r503.status, 502);
  assert.equal(((await r503.json()) as { error: string }).error, "Reddit returned 503.");
});

import assert from "node:assert/strict";
import { after, test } from "node:test";
import { JSDOM } from "jsdom";

import type { HnThread } from "../src/types/hn.ts";
import type { MastodonThread } from "../src/types/mastodon.ts";
import type { XPost } from "../src/types/x.ts";
import { installSrcModuleHooks } from "./helpers/workerHarness.ts";

installSrcModuleHooks();

// Install a real browser-like DOM before importing DOMPurify and censorText so
// DOMPurify initializes against globalThis.window and censorText takes its
// browser DOM (censorDom) branch instead of the Node regex fallback.
const dom = new JSDOM("<!doctype html><html><body></body></html>", {
  url: "https://threadshot.app/generate",
});
const domWindow = dom.window;
Object.assign(globalThis, {
  window: domWindow,
  document: domWindow.document,
  NodeFilter: domWindow.NodeFilter,
});

const { sanitizeHtml } = await import("../src/lib/sanitizeHtml.ts");
const { applyCensoring, censorSafeHtml } = await import("../src/lib/censorText.ts");
const { parseThread } = await import("../src/lib/redditData.ts");
const { fetchBskyThread } = await import("../src/lib/bskyData.ts");
const { fetchMastodonThread } = await import("../src/lib/mastodonData.ts");
const { fetchHnThread } = await import("../src/lib/hnData.ts");

after(() => {
  domWindow.close();
});

const makeXPost = (overrides: Partial<XPost> = {}): XPost => ({
  id: "123",
  html: '<p class="fake-ui" onclick="alert(1)">Hello <script>alert(1)</script><strong>world</strong></p>',
  createdUtc: 1_700_000_000,
  author: { name: "Alice", handle: "alice", isSquare: false, verified: null },
  media: [],
  likes: 1,
  reposts: 0,
  replies: 0,
  ...overrides,
});

const withMockFetch = async (payload: unknown, fn: () => Promise<void>) => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async () =>
    Response.json(payload, { status: 200 })) as unknown as typeof fetch;
  try {
    await fn();
  } finally {
    globalThis.fetch = originalFetch;
  }
};

test("sanitizeHtml strips dangerous elements and all attributes while keeping markdown tags", () => {
  const dirty = [
    '<div class="bg-red-500 fixed inset-0" style="color:red" data-fake="1">',
    '<p onclick="alert(1)">Safe <strong>bold</strong> and <em>italic</em></p>',
    '<a href="javascript:alert(1)" target="_blank">link text</a>',
    '<img src="https://evil.example/x.png" onerror="alert(1)">',
    "<script>alert('xss')</script>",
    '<iframe src="https://evil.example"></iframe>',
    "<svg onload=\"alert(1)\"><path d='M0 0'/></svg>",
    "<style>body { display: none; }</style>",
    "<blockquote><code>const value = 1;</code></blockquote>",
    "</div>",
  ].join("");

  const clean = sanitizeHtml(dirty);
  assert.ok(!clean.includes("<script"));
  assert.ok(!clean.includes("<iframe"));
  assert.ok(!clean.includes("<svg"));
  assert.ok(!clean.includes("<style"));
  assert.ok(!clean.includes("<img"));
  assert.ok(!clean.includes("onclick"));
  assert.ok(!clean.includes("onerror"));
  assert.ok(!clean.includes("javascript:"));
  assert.ok(!clean.includes("class="));
  assert.ok(!clean.includes("style="));
  assert.ok(!clean.includes("data-fake"));
  assert.ok(!clean.includes("href="));
  assert.ok(clean.includes("<p>Safe <strong>bold</strong> and <em>italic</em></p>"));
  assert.ok(clean.includes("<a>link text</a>"));
  assert.ok(clean.includes("<blockquote><code>const value = 1;</code></blockquote>"));
});

test("Reddit parseThread sanitizes submission selftext_html and nested comment body_html", () => {
  const rawThread = [
    {
      data: {
        children: [
          {
            kind: "t3" as const,
            data: {
              id: "post1",
              title: "Test post",
              author: "alice",
              subreddit: "programming",
              subreddit_name_prefixed: "r/programming",
              score: 42,
              num_comments: 2,
              created_utc: 1_700_000_000,
              permalink: "/r/programming/comments/post1/test_post/",
              url: "https://www.reddit.com/r/programming/comments/post1/test_post/",
              is_self: true,
              all_awardings: [],
              selftext_html:
                '<div class="md"><p onclick="evil()">Post <img src=x onerror=alert(1)><em>body</em></p></div>',
            },
          },
        ],
      },
    },
    {
      data: {
        children: [
          {
            kind: "t1" as const,
            data: {
              id: "c1",
              author: "bob",
              body: "Top comment",
              body_html:
                '<p class="spoof">Top <script>steal()</script><strong>comment</strong></p>',
              score: 10,
              created_utc: 1_700_000_100,
              permalink: "/r/programming/comments/post1/test_post/c1/",
              all_awardings: [],
              replies: {
                kind: "Listing" as const,
                data: {
                  children: [
                    {
                      kind: "t1" as const,
                      data: {
                        id: "c2",
                        author: "carol",
                        body: "Nested reply",
                        body_html:
                          '<p><a href="javascript:alert(2)">Nested</a><svg onload="bad()"></svg></p>',
                        score: 3,
                        created_utc: 1_700_000_200,
                        permalink: "/r/programming/comments/post1/test_post/c2/",
                        all_awardings: [],
                        replies: "",
                      },
                    },
                  ],
                },
              },
            },
          },
        ],
      },
    },
  ];

  const [submission, comments] = parseThread(rawThread as unknown as Parameters<typeof parseThread>[0]);
  assert.equal(sanitizeHtml(submission.selftext_html ?? ""), "<div><p>Post <em>body</em></p></div>");
  const top = comments[0];
  assert.equal(top.type, "comment");
  assert.equal(sanitizeHtml(top.body_html), "<p>Top <strong>comment</strong></p>");
  const nested = top.replyTree[0];
  assert.equal(nested.type, "comment");
  assert.equal(sanitizeHtml(nested.body_html), "<p><a>Nested</a></p>");
});

test("X, Bluesky, Mastodon, and Hacker News HTML fields sanitize lazily via sanitizeHtml and censorSafeHtml", async () => {
  const dirtyX = makeXPost({
    fullHtml: '<p style="position:fixed" data-fake="1">Full <iframe src="https://evil.example"></iframe>text</p>',
    communityNote: '<p onclick="bad()">Note <a href="javascript:void(0)">source</a></p>',
    quoted: makeXPost({ id: "q1", html: "<p>Quoted <script>x()</script>post by @alice</p>" }),
    parent: makeXPost({ id: "p1", html: '<p class="fake">Parent <img src=x onerror=y()>post</p>' }),
  });

  assert.equal(sanitizeHtml(dirtyX.html), "<p>Hello <strong>world</strong></p>");
  assert.equal(sanitizeHtml(dirtyX.fullHtml ?? ""), "<p>Full text</p>");
  assert.equal(sanitizeHtml(dirtyX.communityNote ?? ""), "<p>Note <a>source</a></p>");
  assert.equal(sanitizeHtml(dirtyX.quoted?.html ?? ""), "<p>Quoted post by @alice</p>");
  assert.equal(sanitizeHtml(dirtyX.parent?.html ?? ""), "<p>Parent post</p>");

  const censoredQuote = censorSafeHtml(sanitizeHtml(dirtyX.quoted?.html ?? ""), {
    usernames: false,
    subreddits: false,
    handles: true,
    style: "hide",
  });
  assert.equal(censoredQuote, "<p>Quoted post by </p>");

  await withMockFetch(
    {
      post: makeXPost({ html: '<p class="bsky">Hi <script>x()</script>@alice.bsky.social</p>' }),
      replies: [makeXPost({ id: "r1", html: '<p onclick="x()">Reply <em>clean</em></p>' })],
    },
    async () => {
      const bsky = await fetchBskyThread("alice.bsky.social/3kxyz");
      assert.equal(sanitizeHtml(bsky.post.html), "<p>Hi @alice.bsky.social</p>");
      assert.equal(sanitizeHtml(bsky.replies[0].html), "<p>Reply <em>clean</em></p>");
    }
  );

  const mastodonPayload: MastodonThread = {
    sourceUrl: "https://mastodon.social/@alice/100",
    post: makeXPost({
      html: '<p class="h-card"><a href="javascript:alert(1)">@bob</a><svg onload="x()"></svg></p>',
    }),
    replies: [makeXPost({ id: "m2", html: '<p style="color:red">Federated reply</p>' })],
  };
  await withMockFetch(mastodonPayload, async () => {
    const mastodon = await fetchMastodonThread({ host: "mastodon.social", id: "100" });
    assert.equal(sanitizeHtml(mastodon.post.html), "<p><a>@bob</a></p>");
    assert.equal(sanitizeHtml(mastodon.replies[0].html), "<p>Federated reply</p>");
  });

  const hnPayload: HnThread = {
    story: {
      id: 1,
      type: "story",
      title: "Show HN",
      by: "alice",
      time: 1_700_000_000,
      score: 100,
      comments: 1,
      html: '<p class="hn">Story <script>evil()</script>text</p>',
    },
    comments: [
      {
        id: 2,
        by: "bob",
        time: 1_700_000_100,
        html: '<p onclick="evil()">Comment <code>x</code></p>',
        replies: [
          {
            id: 3,
            by: "carol",
            time: 1_700_000_200,
            html: '<p><img src=x onerror=alert(1)>Deep reply</p>',
            replies: [],
          },
        ],
      },
    ],
  };
  await withMockFetch(hnPayload, async () => {
    const hn = await fetchHnThread("1");
    assert.equal(sanitizeHtml(hn.story.html ?? ""), "<p>Story text</p>");
    assert.equal(sanitizeHtml(hn.comments[0].html), "<p>Comment <code>x</code></p>");
    assert.equal(sanitizeHtml(hn.comments[0].replies[0].html), "<p>Deep reply</p>");
  });
});

test("browser DOM redaction (censorDom) masks usernames, subreddits, and handles in box, scribble, and hide modes", () => {
  assert.notEqual(typeof document, "undefined");

  const input =
    '<p title="u/alice r/cats @bob">Ping u/alice, /u/dana, user/eve in r/cats with @bob, @alice.bsky.social, and @carol@mastodon.social. Keep bob@example.com and menu/alice.</p>';

  const boxed = applyCensoring(input, {
    usernames: true,
    subreddits: true,
    handles: true,
    style: "box",
  });
  const boxDoc = domWindow.document.createElement("div");
  boxDoc.innerHTML = boxed;
  const paragraph = boxDoc.querySelector("p");
  assert.equal(paragraph?.getAttribute("title"), "u/alice r/cats @bob");
  assert.ok(boxed.includes("bob@example.com"));
  assert.ok(boxed.includes("menu/alice"));
  assert.ok(boxDoc.textContent?.includes("Ping u/xxxxx, /u/xxxx, user/xxx in r/xxxx"));
  assert.ok(!boxDoc.textContent?.includes("alice.bsky.social"));
  assert.ok(!boxDoc.textContent?.includes("dana"));
  assert.ok(!boxDoc.textContent?.includes("eve"));
  assert.ok(!boxDoc.textContent?.includes("cats"));
  assert.ok(!boxDoc.textContent?.includes("carol@mastodon.social"));
  const spans = [...boxDoc.querySelectorAll("span.redacted")];
  assert.equal(spans.length, 7);
  for (const span of spans) {
    assert.equal(span.getAttribute("data-style"), "box");
    assert.match(span.textContent ?? "", /^x+$/);
  }

  const scribbled = applyCensoring("<p>Hi @alice.bsky.social and u/bob</p>", {
    usernames: true,
    subreddits: false,
    handles: true,
    style: "scribble",
  });
  const scribbleDoc = domWindow.document.createElement("div");
  scribbleDoc.innerHTML = scribbled;
  const svgs = [...scribbleDoc.querySelectorAll("span.redacted[data-style='scribble'] svg")];
  assert.equal(svgs.length, 2);
  for (const svg of svgs) {
    assert.equal(svg.getAttribute("aria-hidden"), "true");
    assert.equal(svg.getAttribute("preserveAspectRatio"), "none");
    assert.match(svg.getAttribute("viewBox") ?? "", /^0 0 \d+ 12$/);
    const path = svg.querySelector("path");
    assert.ok(path?.getAttribute("d")?.startsWith("M"));
  }

  const hidden = applyCensoring("<p>u/alice r/cats @bob</p>", {
    usernames: true,
    subreddits: true,
    handles: true,
    style: "hide",
  });
  assert.equal(hidden, "<p>  </p>");
});

test("browser DOM redaction skips existing .redacted, svg, style, and script subtrees and sanitizes invalid style", () => {
  const html =
    '<p><span class="redacted" data-style="box">u/already</span><svg><text>@insideSvg</text></svg><span>u/target</span></p>';
  const result = applyCensoring(html, {
    usernames: true,
    subreddits: false,
    handles: true,
    style: '" onclick="alert(1)' as never,
  });

  const container = domWindow.document.createElement("div");
  container.innerHTML = result;
  assert.equal(container.querySelector("svg text")?.textContent, "@insideSvg");
  const redactedSpans = [...container.querySelectorAll("span.redacted")];
  assert.equal(redactedSpans.length, 2);
  assert.equal(redactedSpans[0].textContent, "u/already");
  assert.equal(redactedSpans[1].getAttribute("data-style"), "box");
  assert.equal(redactedSpans[1].textContent, "xxxxxx");
  assert.ok(!result.includes("onclick"));
});

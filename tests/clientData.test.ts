import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";

import { bskyPostUrl, fetchBskyThread } from "../src/lib/bskyData.ts";
import {
  fetchHnThread,
  hnItemUrl,
  hnSite,
  shownHnComments,
  sortedHnComments,
} from "../src/lib/hnData.ts";
import { fetchMastodonThread } from "../src/lib/mastodonData.ts";
import { setSanitizerForTest } from "../src/lib/sanitizeHtml.ts";
import {
  hnPickTree,
  redditPickTree,
  shownComments,
  shownXReplies,
  visibleRedditAuthorIds,
  xPickTree,
} from "../src/lib/shownThread.ts";
import {
  cleanedXPost,
  fetchXPost,
  fetchXReplies,
  fetchXTranslation,
  isXThread,
} from "../src/lib/xData.ts";
import type { HnComment, HnThread } from "../src/types/hn.ts";
import type { RedditComment } from "../src/types/reddit.ts";
import type { XPost } from "../src/types/x.ts";

const realFetch = globalThis.fetch;

beforeEach(() => {
  setSanitizerForTest((html) => html.replace(/<script[\s\S]*?<\/script>/gi, ""));
});

afterEach(() => {
  globalThis.fetch = realFetch;
  setSanitizerForTest(null);
});

const makeXPost = (overrides: Partial<XPost> = {}): XPost => ({
  id: "100",
  author: {
    name: "Alice",
    handle: "alice",
    avatar: "https://pbs.twimg.com/a.jpg",
    isSquare: false,
    verified: null,
  },
  createdUtc: 1700000000,
  html: "<p>Hello</p>",
  likes: 10,
  replies: 2,
  media: [],
  ...overrides,
});

// --- xData.ts ---

test("xData validates depth < 5, HTTPS URLs, and cleans HTML across nested posts", async () => {
  // Build chain of depth 5 (exceeds depth < 5 guard)
  let deep: XPost = makeXPost({ id: "0" });
  for (let i = 1; i <= 5; i += 1) {
    deep = makeXPost({ id: String(i), parent: deep });
  }
  assert.equal(isXThread({ post: deep, replies: [] }), false);

  // Depth 4 is valid
  let okDepth: XPost = makeXPost({ id: "0" });
  for (let i = 1; i <= 4; i += 1) {
    okDepth = makeXPost({ id: String(i), parent: okDepth });
  }
  assert.equal(isXThread({ post: okDepth, replies: [] }), true);

  // Rejects non-https avatar or media URL
  assert.equal(
    isXThread({
      post: makeXPost({
        author: { name: "A", handle: "a", avatar: "http://evil.example/a.png", isSquare: false, verified: null },
      }),
      replies: [],
    }),
    false
  );
  assert.equal(
    isXThread({
      post: makeXPost({
        media: [{ type: "photo", url: "javascript:alert(1)", width: 1, height: 1 }],
      }),
      replies: [],
    }),
    false
  );

  // cleanedXPost sanitizes html, fullHtml, communityNote, quoted, and parent
  const cleaned = cleanedXPost(
    makeXPost({
      html: "<p>Main</p><script>x</script>",
      fullHtml: "<p>Full</p><script>x</script>",
      communityNote: "<p>Note</p><script>x</script>",
      quoted: makeXPost({ html: "<p>Quoted</p><script>x</script>" }),
      parent: makeXPost({ html: "<p>Parent</p><script>x</script>" }),
    })
  );
  assert.equal(cleaned.html, "<p>Main</p>");
  assert.equal(cleaned.fullHtml, "<p>Full</p>");
  assert.equal(cleaned.communityNote, "<p>Note</p>");
  assert.equal(cleaned.quoted?.html, "<p>Quoted</p>");
  assert.equal(cleaned.parent?.html, "<p>Parent</p>");
});

test("fetchXPost, fetchXReplies, and fetchXTranslation handle valid and error responses", async () => {
  globalThis.fetch = async () =>
    Response.json(makeXPost({ html: "<p>Hi</p><script>bad()</script>" }));
  const post = await fetchXPost("100");
  assert.equal(post.html, "<p>Hi</p>");

  globalThis.fetch = async () =>
    Response.json({ error: "Not found" }, { status: 404 });
  await assert.rejects(() => fetchXPost("100"), /Not found/);

  globalThis.fetch = async () =>
    Response.json([
      makeXPost({ id: "r1", html: "<p>Good</p><script>x</script>" }),
      { broken: true },
    ]);
  const replies = await fetchXReplies("100");
  assert.equal(replies.length, 1);
  assert.equal(replies[0].html, "<p>Good</p>");

  globalThis.fetch = async () => new Response("", { status: 500 });
  await assert.rejects(() => fetchXReplies("100"), /Could not load the replies/);

  globalThis.fetch = async () =>
    Response.json({ html: "<p>Bonjour</p><script>x</script>", from: "fr" });
  assert.deepEqual(await fetchXTranslation("100", "en"), { html: "<p>Bonjour</p>", from: "fr" });

  globalThis.fetch = async () => Response.json({ html: null });
  assert.equal(await fetchXTranslation("100", "en"), null);

  globalThis.fetch = async () => new Response("", { status: 502 });
  await assert.rejects(() => fetchXTranslation("100", "en"), /Could not load the translation/);
});

// --- bskyData.ts ---

test("bskyData builds URLs, validates refs, and sanitizes fetched threads", async () => {
  assert.equal(bskyPostUrl("alice.bsky.social", "3kxyz"), "https://bsky.app/profile/alice.bsky.social/post/3kxyz");

  await assert.rejects(() => fetchBskyThread("invalid-ref"), /does not look like a link/);
  await assert.rejects(() => fetchBskyThread("a/b/c"), /does not look like a link/);

  globalThis.fetch = async (input) => {
    assert.match(String(input), /actor=alice\.bsky\.social&rkey=3kxyz/);
    return Response.json({
      post: makeXPost({ html: "<p>Bsky</p><script>x</script>" }),
      replies: [makeXPost({ id: "r1", html: "<p>Reply</p><script>x</script>" })],
    });
  };
  const thread = await fetchBskyThread("Alice.Bsky.Social/3kxyz");
  assert.equal(thread.post.html, "<p>Bsky</p>");
  assert.equal(thread.replies[0].html, "<p>Reply</p>");

  globalThis.fetch = async () => Response.json({ post: { bad: true }, replies: [] });
  await assert.rejects(() => fetchBskyThread("alice.bsky.social/3kxyz"), /can't read/);
});

// --- mastodonData.ts ---

test("mastodonData validates https sourceUrl and sanitizes threads", async () => {
  globalThis.fetch = async () =>
    Response.json({
      post: makeXPost({ html: "<p>Toot</p><script>x</script>" }),
      replies: [],
      sourceUrl: "https://mastodon.social/@alice/123",
    });
  const thread = await fetchMastodonThread({ host: "mastodon.social", id: "123" });
  assert.equal(thread.post.html, "<p>Toot</p>");

  globalThis.fetch = async () =>
    Response.json({
      post: makeXPost(),
      replies: [],
      sourceUrl: "http://mastodon.social/@alice/123",
    });
  await assert.rejects(
    () => fetchMastodonThread({ host: "mastodon.social", id: "123" }),
    /can't read/
  );
});

// --- hnData.ts ---

test("hnData validates MAX_DEPTH = 100, story URLs, sorting, and shown comments", async () => {
  assert.equal(hnSite("https://www.example.com/path"), "example.com");
  assert.equal(hnSite("not a url"), "");
  assert.equal(hnSite(undefined), "");
  assert.equal(hnItemUrl(42), "https://news.ycombinator.com/item?id=42");

  const validThread: HnThread = {
    story: {
      id: 1,
      type: "story",
      title: "HN Post",
      by: "pg",
      time: 100,
      score: 50,
      comments: 2,
      url: "https://example.com",
      html: "<p>Story</p><script>x</script>",
    },
    comments: [
      { id: 2, by: "b", time: 300, html: "<p>Newer</p><script>x</script>", replies: [] },
      { id: 3, by: "a", time: 200, html: "<p>Older</p>", replies: [] },
    ],
  };

  globalThis.fetch = async () => Response.json(validThread);
  const fetched = await fetchHnThread("1");
  assert.equal(fetched.story.html, "<p>Story</p>");
  assert.equal(fetched.comments[0].html, "<p>Newer</p>");

  // Sorting & shownHnComments
  const oldest = sortedHnComments(fetched.comments, true);
  assert.deepEqual(oldest.map((comment) => comment.id), [3, 2]);
  assert.deepEqual(
    shownHnComments(fetched, { showComments: true, commentSort: "old", topLevelComments: 1 }).map((comment) => comment.id),
    [3]
  );
  assert.deepEqual(
    shownHnComments({ ...fetched, focus: 2 }, { showComments: true, commentSort: "best", topLevelComments: 5 }).map((comment) => comment.id),
    [2]
  );
  assert.deepEqual(
    shownHnComments(fetched, { showComments: false, commentSort: "best", topLevelComments: 5 }),
    []
  );

  // Rejects non-http story URL
  globalThis.fetch = async () =>
    Response.json({
      ...validThread,
      story: { ...validThread.story, url: "javascript:alert(1)" },
    });
  await assert.rejects(() => fetchHnThread("1"), /can't read/);

  // Rejects comment nesting at MAX_DEPTH = 100
  let deepComment: HnComment = { id: 1000, by: "a", time: 1, html: "<p>leaf</p>", replies: [] };
  for (let i = 0; i < 100; i += 1) {
    deepComment = { id: i, by: "a", time: 1, html: "<p>c</p>", replies: [deepComment] };
  }
  globalThis.fetch = async () => Response.json({ ...validThread, comments: [deepComment] });
  await assert.rejects(() => fetchHnThread("1"), /can't read/);
});

// --- shownThread.ts ---

test("shownThread sorts X replies, filters bots, builds pick trees, and collects visible Reddit author IDs", () => {
  const xReplies = [
    makeXPost({ id: "a", likes: 5, createdUtc: 200 }),
    makeXPost({ id: "b", likes: 20, createdUtc: 100 }),
    makeXPost({ id: "c", likes: 10, createdUtc: 300 }),
  ];
  assert.deepEqual(shownXReplies(undefined, "top", 2), []);
  assert.deepEqual(shownXReplies(xReplies, "top", 2).map((reply) => reply.id), ["a", "b"]);
  assert.deepEqual(shownXReplies(xReplies, "likes", 2).map((reply) => reply.id), ["b", "c"]);
  assert.deepEqual(shownXReplies(xReplies, "new", 2).map((reply) => reply.id), ["c", "a"]);
  assert.deepEqual(xPickTree(xReplies, "likes").map((node) => node.id), ["b", "c", "a"]);

  const hnComments: HnComment[] = [
    { id: 10, by: "u", time: 1, html: "<p>hi</p>", replies: [{ id: 11, by: "v", time: 2, html: "<p>re</p>", replies: [] }] },
  ];
  const hnTree = hnPickTree(hnComments);
  assert.equal(hnTree[0].id, "10");
  assert.equal(hnTree[0].children[0].id, "11");

  const redditComment = (id: string, author: string, fullname: string | undefined, replies: RedditComment[] = []): RedditComment =>
    ({
      type: "comment",
      id,
      subreddit: "test",
      author,
      author_fullname: fullname,
      permalink: `/r/test/comments/1/t/${id}/`,
      created_utc: 1,
      score: 1,
      stickied: false,
      is_submitter: false,
      body_html: "<p>hi</p>",
      replyTree: replies,
      awardCount: 0,
    }) as RedditComment;

  const comments: RedditComment[] = [
    redditComment("bot1", "AutoModerator", "t2_bot1"),
    redditComment("c1", "alice", "t2_alice", [
      redditComment("c1r1", "bob", "t2_bob", [
        redditComment("c1r1r1", "carol", "t2_carol"),
      ]),
      redditComment("c1r2", "dave", "t2_dave"),
    ]),
    redditComment("c2", "eve", "invalid_id"),
    redditComment("c3", "frank", "t2_frank"),
  ];

  assert.deepEqual(
    shownComments(comments, { showComments: false, hideBots: true, topLevelComments: 2 }),
    []
  );
  assert.deepEqual(
    shownComments(comments, { showComments: true, hideBots: true, topLevelComments: 2 }).map((c) => c.id),
    ["c1", "c2"]
  );
  assert.deepEqual(redditPickTree(comments, true).map((n) => n.id), ["c1", "c2", "c3"]);

  // Visible author IDs with default limits (topLevel: 2, replies: 1, depth: 1)
  assert.deepEqual(
    visibleRedditAuthorIds(comments, {
      showComments: true,
      hideBots: true,
      topLevelComments: 2,
      commentReplies: 1,
      replyDepth: 1,
      pickedIds: null,
      isChoosing: false,
    }),
    ["t2_alice", "t2_bob"]
  );

  // Raising replyDepth includes carol; picking c3 includes frank
  assert.deepEqual(
    visibleRedditAuthorIds(comments, {
      showComments: true,
      hideBots: true,
      topLevelComments: 2,
      commentReplies: 1,
      replyDepth: 2,
      pickedIds: null,
      isChoosing: false,
    }),
    ["t2_alice", "t2_bob", "t2_carol"]
  );
  assert.deepEqual(
    visibleRedditAuthorIds(comments, {
      showComments: true,
      hideBots: true,
      topLevelComments: 2,
      commentReplies: 1,
      replyDepth: 2,
      pickedIds: new Set(["c3"]),
      isChoosing: false,
    }),
    ["t2_frank"]
  );
  assert.deepEqual(
    visibleRedditAuthorIds(comments, {
      showComments: false,
      hideBots: true,
      topLevelComments: 2,
      commentReplies: 1,
      replyDepth: 2,
      pickedIds: null,
      isChoosing: false,
    }),
    []
  );
});

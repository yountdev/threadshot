import assert from "node:assert/strict";
import { afterEach, test } from "node:test";

import { editorTargetFor, editorTargetInText } from "../src/lib/links.ts";
import { pasteActionFor, platformName } from "../src/lib/pasteAnywhere.ts";
import { canonicalSourceUrl } from "../src/server/historyCore.ts";
import { fetchHnThread, hnHtml, MAX_FIREBASE_ITEMS } from "../src/server/hn.ts";
import { UpstreamError } from "../src/server/upstream.ts";
import type { HnComment } from "../src/types/hn.ts";

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

const path = (link: string, ownHost?: string) =>
  editorTargetFor(new URL(link), ownHost)?.path ?? null;

test("Hacker News item links open the editor", () => {
  assert.equal(path("https://news.ycombinator.com/item?id=8863"), "/generate?hn=8863");
  assert.equal(path("https://news.ycombinator.com/item?id=8863&p=2"), "/generate?hn=8863");
  assert.equal(path("https://threadshot.app/item?id=8863"), "/generate?hn=8863");
  assert.equal(path("http://localhost:4321/item?id=8863", "localhost:4321"), "/generate?hn=8863");
  assert.equal(path("https://news.ycombinator.com/user?id=pg"), null);
  assert.equal(path("https://news.ycombinator.com/item?id=abc"), null);
  assert.equal(path("https://example.com/item?id=8863"), null);
  assert.deepEqual(
    editorTargetInText("worth a read: https://news.ycombinator.com/item?id=8863."),
    { platform: "hn", path: "/generate?hn=8863" }
  );
});

test("pasting an HN link over another post asks first", () => {
  const place = { host: "threadshot.app", pathname: "/generate", search: "?x=20" };
  const action = pasteActionFor("https://news.ycombinator.com/item?id=1", place);
  assert.equal(action?.kind, "confirm");
  assert.equal(platformName({ platform: "hn", path: "" }), "Hacker News post");
  assert.deepEqual(
    pasteActionFor("https://news.ycombinator.com/item?id=1", { ...place, search: "?hn=1" }),
    { kind: "same" }
  );
});

test("history keeps HN links in one form", () => {
  assert.deepEqual(canonicalSourceUrl("https://news.ycombinator.com/item?id=8863&p=2"), {
    platform: "hn",
    url: "https://news.ycombinator.com/item?id=8863",
  });
  assert.equal(canonicalSourceUrl("https://news.ycombinator.com/item?id=x"), null);
  assert.equal(canonicalSourceUrl("https://news.ycombinator.com/user?id=8863"), null);
});

test("HN text becomes paragraphs with italics kept", () => {
  assert.equal(hnHtml("one<p>two <i>three</i>"), "<p>one<p>two <em>three</em>");
  assert.equal(hnHtml("<pre><code>x</code></pre>"), "<pre><code>x</code></pre>");
  assert.equal(hnHtml(null), "");
});

// A fake HN: items by id, and Algolia trees by id.
const serve = (
  items: Record<number, object | null>,
  algolia: Record<number, object> = {}
) => {
  const calls: string[] = [];
  globalThis.fetch = async (input) => {
    const url = String(input);
    calls.push(url);
    const firebase = /\/item\/(\d+)\.json$/.exec(url);
    if (firebase) {
      return Response.json(items[Number(firebase[1])] ?? null);
    }
    const tree = algolia[Number(/\/items\/(\d+)$/.exec(url)?.[1])];
    return tree ? Response.json(tree) : new Response("", { status: 404 });
  };
  return calls;
};

const ids = (comments: HnComment[]): unknown[] =>
  comments.map((comment) =>
    comment.replies.length ? [comment.id, ids(comment.replies)] : comment.id
  );

test("a small thread comes from HN's API in its ranked order", async () => {
  const calls = serve({
    1: { id: 1, type: "story", by: "pg", time: 10, title: "Hi", score: 5, descendants: 3, kids: [3, 2], url: "https://a.example/x" },
    2: { id: 2, type: "comment", by: "a", time: 11, text: "first", parent: 1 },
    3: { id: 3, type: "comment", by: "b", time: 12, text: "second", parent: 1, kids: [4] },
    4: { id: 4, type: "comment", by: "pg", time: 13, text: "reply", parent: 3 },
  });
  const thread = await fetchHnThread(1);
  assert.deepEqual(ids(thread.comments), [[3, [4]], 2]);
  assert.equal(thread.story.url, "https://a.example/x");
  assert.equal(thread.story.comments, 3);
  assert.equal(thread.comments[0].html, "<p>second");
  assert.ok(calls.every((url) => url.includes("firebaseio")));
});

test("deleted comments stay only to hold up their replies", async () => {
  serve({
    1: { id: 1, type: "story", by: "pg", time: 10, title: "Hi", kids: [2, 3] },
    2: { id: 2, type: "comment", deleted: true, time: 11, kids: [4] },
    3: { id: 3, type: "comment", dead: true, by: "x", time: 12, text: "spam" },
    4: { id: 4, type: "comment", by: "a", time: 13, text: "still here" },
  });
  const thread = await fetchHnThread(1);
  assert.deepEqual(ids(thread.comments), [[2, [4]]]);
  assert.equal(thread.comments[0].by, undefined);
});

test("a big thread comes from Algolia, ordered by what HN's API read", async () => {
  const kids = Array.from({ length: MAX_FIREBASE_ITEMS + 5 }, (_, index) => 1000 - index);
  const items: Record<number, object> = {
    1: { id: 1, type: "story", by: "pg", time: 10, title: "Big", kids },
  };
  for (const id of kids) {
    items[id] = { id, type: "comment", by: "u", time: id, text: "t", parent: 1 };
  }
  const calls = serve(items, {
    1: {
      id: 1,
      children: kids.toSorted((a, b) => a - b).map((id) => ({
        id,
        type: "comment",
        author: "u",
        created_at_i: id,
        text: "t",
        children: [],
      })),
    },
  });
  const thread = await fetchHnThread(1);
  assert.deepEqual(thread.comments.map((comment) => comment.id), kids);
  assert.equal(calls.filter((url) => url.includes("firebaseio")).length, MAX_FIREBASE_ITEMS);
  assert.equal(calls.filter((url) => url.includes("algolia")).length, 1);
});

test("a comment link shows its story and that comment", async () => {
  serve(
    {
      1: { id: 1, type: "story", by: "pg", time: 10, title: "Hi", kids: [2] },
      2: { id: 2, type: "comment", by: "a", time: 11, text: "top", parent: 1, kids: [3] },
      3: { id: 3, type: "comment", by: "b", time: 12, text: "focus", parent: 2, kids: [4] },
      4: { id: 4, type: "comment", by: "c", time: 13, text: "reply", parent: 3 },
    },
    { 3: { id: 3, story_id: 1, children: [] } }
  );
  const thread = await fetchHnThread(3);
  assert.equal(thread.story.title, "Hi");
  assert.equal(thread.focus, 3);
  assert.deepEqual(ids(thread.comments), [[3, [4]]]);
});

test("a comment Algolia hasn't indexed walks up to its story", async () => {
  serve({
    1: { id: 1, type: "story", by: "pg", time: 10, title: "New", kids: [2] },
    2: { id: 2, type: "comment", by: "a", time: 11, text: "top", parent: 1, kids: [3] },
    3: { id: 3, type: "comment", by: "b", time: 12, text: "focus", parent: 2 },
  });
  const thread = await fetchHnThread(3);
  assert.equal(thread.story.title, "New");
  assert.deepEqual(ids(thread.comments), [3]);
});

test("missing items and HN outages", async () => {
  serve({});
  await assert.rejects(fetchHnThread(5), (error) => error instanceof UpstreamError && error.status === 404);
  globalThis.fetch = async () => new Response("", { status: 500 });
  await assert.rejects(fetchHnThread(5), (error) => error instanceof UpstreamError && error.status === 502);
});

test("Algolia tree filters dead/deleted comments and caps deep recursion", async () => {
  const kids = Array.from({ length: MAX_FIREBASE_ITEMS + 5 }, (_, index) => 2000 + index);
  const items: Record<number, object> = {
    1: { id: 1, type: "story", by: "pg", time: 10, title: "Big", kids },
  };
  for (const id of kids) {
    items[id] = { id, type: "comment", by: "user", time: id, text: "t", parent: 1 };
  }
  let deep: {
    id: number;
    type: string;
    author: string;
    created_at_i: number;
    text: string;
    children: object[];
  } = {
    id: 3119,
    type: "comment",
    author: "leaf",
    created_at_i: 3119,
    text: "leaf",
    children: [],
  };
  for (let id = 3118; id >= 3000; id -= 1) {
    deep = {
      id,
      type: "comment",
      author: "nested",
      created_at_i: id,
      text: "deep",
      children: [deep],
    };
  }
  serve(items, {
    1: {
      id: 1,
      children: [
        { id: 2000, type: "comment", author: "spam", dead: true, created_at_i: 11, text: "dead", children: [] },
        {
          id: 2001,
          type: "comment",
          author: "gone",
          deleted: true,
          created_at_i: 12,
          text: "hidden",
          children: [{ id: 2002, type: "comment", author: "live", created_at_i: 13, text: "kept", children: [] }],
        },
        deep,
      ],
    },
  });
  const thread = await fetchHnThread(1);
  assert.deepEqual(ids(thread.comments.slice(0, 1)), [[2001, [2002]]]);
  assert.equal(thread.comments[0].by, undefined);
  assert.equal(thread.comments[0].html, "");

  let depth = 0;
  let current: HnComment | undefined = thread.comments[1];
  while (current) {
    depth += 1;
    current = current.replies[0];
  }
  assert.equal(depth, 100);
});

test("rejects non-JSON HTML and oversized responses from HN API", async () => {
  globalThis.fetch = async () =>
    new Response("<html>challenge</html>", {
      status: 200,
      headers: { "Content-Type": "text/html" },
    });
  await assert.rejects(
    fetchHnThread(5),
    (error: unknown) => error instanceof UpstreamError && error.status === 502,
  );

  let cancelled = false;
  globalThis.fetch = async () =>
    new Response(
      new ReadableStream({
        start(controller) {
          controller.enqueue(new TextEncoder().encode("{}"));
        },
        cancel() {
          cancelled = true;
        },
      }),
      {
        status: 200,
        headers: { "Content-Type": "application/json", "Content-Length": String(5 * 1024 * 1024) },
      },
    );
  await assert.rejects(
    fetchHnThread(5),
    (error: unknown) => error instanceof UpstreamError && error.status === 502,
  );
  assert.equal(cancelled, true);
});

test("rejects unsupported HN item types, deleted parent stories, and network failures", async () => {
  // Pollopt is not a supported story type
  serve({ 50: { id: 50, type: "pollopt", by: "u", time: 10, text: "Option A" } });
  await assert.rejects(
    () => fetchHnThread(50),
    (err: unknown) => err instanceof UpstreamError && err.status === 404
  );

  // Comment pointing to a deleted story -> 404
  serve({
    51: { id: 51, type: "comment", by: "u", time: 11, text: "orphan", parent: 52 },
    52: { id: 52, type: "story", deleted: true, time: 10 },
  });
  await assert.rejects(
    () => fetchHnThread(51),
    (err: unknown) => err instanceof UpstreamError && err.status === 404
  );

  // Network error -> 502
  globalThis.fetch = async () => {
    throw new Error("socket hang up");
  };
  await assert.rejects(
    () => fetchHnThread(1),
    (err: unknown) => err instanceof UpstreamError && err.status === 502
  );
});

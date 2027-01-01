import assert from "node:assert/strict";
import { afterEach, test } from "node:test";

import { hnAltText, type AltOptions } from "../src/lib/altText.ts";
import { editorTargetFor, editorTargetInText } from "../src/lib/links.ts";
import { pasteActionFor, platformName } from "../src/lib/pasteAnywhere.ts";
import { isPoll, pollDisplay } from "../src/lib/pollData.ts";
import { canonicalSourceUrl } from "../src/server/historyCore.ts";
import {
  fetchHnThread,
  hnHtml,
  MAX_FIREBASE_ITEMS,
  MAX_POLL_OPTIONS,
} from "../src/server/hn.ts";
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


test("BFS preserves sibling top-level comments under a 1500-reply branch and prunes cut-off placeholders", async () => {
  const topIds = Array.from({ length: 45 }, (_, index) => 100 + index);
  const items: Record<number, object> = {
    1: { id: 1, type: "story", by: "pg", time: 10, title: "Busy", descendants: 1600, kids: topIds },
  };
  for (const id of topIds) {
    items[id] = { id, type: "comment", by: "u", time: id, text: `top ${id}`, parent: 1 };
  }
  // Branch 0 has 1500 direct children; branch 1 is deleted with a child that would be cut off past MAX_COMMENTS.
  const hugeBranchChildren = Array.from({ length: 1500 }, (_, index) => 10000 + index).map((id) => ({
    id,
    type: "comment",
    author: "replier",
    created_at_i: id,
    text: "reply",
    children: [],
  }));
  const algoliaChildren = topIds.map((id, index) => {
    if (index === 0) {
      return { id, type: "comment", author: "u", created_at_i: id, text: "first", children: hugeBranchChildren };
    }
    if (index === 1) {
      return {
        id,
        type: "comment",
        author: null,
        deleted: true,
        created_at_i: id,
        text: null,
        children: [{ id: 99999, type: "comment", author: "late", created_at_i: 99999, text: "cut", children: [] }],
      };
    }
    return { id, type: "comment", author: "u", created_at_i: id, text: `top ${id}`, children: [] };
  });
  serve(items, { 1: { id: 1, children: algoliaChildren } });

  const thread = await fetchHnThread(1);
  // 44 live top-level comments survive (the deleted one whose child was cut off past 1500 is pruned).
  assert.equal(thread.comments.length, 44);
  assert.equal(thread.comments[0].id, 100);
  assert.equal(thread.comments.at(-1)?.id, 144);
  assert.ok(!thread.comments.some((comment) => comment.id === 101));
});

test("a 100-deep focused comment chain stays within the 100-level client depth limit", async () => {
  // Build a 105-deep chain under focused comment 500.
  let deep: {
    id: number;
    type: string;
    author: string;
    created_at_i: number;
    text: string;
    children: object[];
  } = {
    id: 605,
    type: "comment",
    author: "leaf",
    created_at_i: 605,
    text: "leaf",
    children: [],
  };
  for (let id = 604; id >= 501; id -= 1) {
    deep = { id, type: "comment", author: "u", created_at_i: id, text: "nested", children: [deep] };
  }
  const items: Record<number, object> = {
    1: { id: 1, type: "story", by: "pg", time: 10, title: "Deep", kids: [500] },
    500: { id: 500, type: "comment", by: "root", time: 11, text: "focus", parent: 1, kids: [501] },
  };
  for (let id = 501; id <= 605; id += 1) {
    items[id] = {
      id,
      type: "comment",
      by: "u",
      time: id,
      text: "nested",
      parent: id - 1,
      kids: id < 605 ? [id + 1] : [],
    };
  }
  serve(items, { 500: { id: 500, story_id: 1, children: [deep] } });

  const thread = await fetchHnThread(500);
  assert.equal(thread.focus, 500);
  let levels = 0;
  let current: HnComment | undefined = thread.comments[0];
  while (current) {
    levels += 1;
    current = current.replies[0];
  }
  // Total levels including focused root (depth 0..99) must be <= 100.
  assert.equal(levels, 100);
});

test("parent-walk hop exhaustion during Algolia outage throws 502 while missing ancestor throws 404", async () => {
  // 12 hops below story 1 (exceeds MAX_PARENT_HOPS = 10) with no Algolia response.
  const deepItems: Record<number, object> = {
    1: { id: 1, type: "story", by: "pg", time: 10, title: "Root", kids: [2] },
  };
  for (let id = 2; id <= 13; id += 1) {
    deepItems[id] = { id, type: "comment", by: "u", time: id, text: "c", parent: id - 1 };
  }
  serve(deepItems);
  await assert.rejects(
    fetchHnThread(13),
    (error) => error instanceof UpstreamError && error.status === 502
  );

  // Missing parent within 10 hops still returns 404.
  serve({
    2: { id: 2, type: "comment", by: "a", time: 11, text: "orphan", parent: 999 },
    3: { id: 3, type: "comment", by: "b", time: 12, text: "child", parent: 2 },
  });
  await assert.rejects(
    fetchHnThread(3),
    (error) => error instanceof UpstreamError && error.status === 404
  );

  // Deleted story within 10 hops still returns 404.
  serve({
    1: { id: 1, type: "story", deleted: true, time: 10 },
    2: { id: 2, type: "comment", by: "a", time: 11, text: "child", parent: 1 },
  });
  await assert.rejects(
    fetchHnThread(2),
    (error) => error instanceof UpstreamError && error.status === 404
  );
});

test("large stories start Algolia in parallel with Firebase readTree", async () => {
  const kids = Array.from({ length: MAX_FIREBASE_ITEMS + 2 }, (_, index) => 100 + index);
  const items: Record<number, object> = {
    1: { id: 1, type: "story", by: "pg", time: 10, title: "Popular", descendants: 50, kids },
  };
  for (const id of kids) {
    items[id] = { id, type: "comment", by: "u", time: id, text: "t", parent: 1 };
  }
  const algoliaTree = {
    id: 1,
    children: kids.map((id) => ({ id, type: "comment", author: "u", created_at_i: id, text: "t", children: [] })),
  };

  let releaseChildren!: () => void;
  const childrenGate = new Promise<void>((resolve) => {
    releaseChildren = resolve;
  });
  let algoliaStarted = false;

  globalThis.fetch = async (input) => {
    const url = String(input);
    if (url.includes("algolia")) {
      algoliaStarted = true;
      releaseChildren();
      return Response.json(algoliaTree);
    }
    const id = Number(/\/item\/(\d+)\.json$/.exec(url)?.[1]);
    if (id !== 1) {
      // Child Firebase reads wait until Algolia has started; a sequential implementation would deadlock.
      await childrenGate;
    }
    return Response.json(items[id] ?? null);
  };

  const thread = await fetchHnThread(1);
  assert.equal(algoliaStarted, true);
  assert.equal(thread.comments.length, kids.length);
});

test("comment links start Firebase readTree in parallel with Algolia and reserve budget for parent lookup", async () => {
  const kids = Array.from({ length: MAX_FIREBASE_ITEMS + 5 }, (_, index) => 500 + index);
  const items: Record<number, object> = {
    1: { id: 1, type: "story", by: "pg", time: 10, title: "Story", kids: [2] },
    2: { id: 2, type: "comment", by: "a", time: 11, text: "parent", parent: 1, kids: [3] },
    3: { id: 3, type: "comment", by: "b", time: 12, text: "focus", parent: 2, kids },
  };
  for (const id of kids) {
    items[id] = { id, type: "comment", by: "u", time: id, text: "reply", parent: 3 };
  }

  let releaseAlgolia!: () => void;
  const algoliaGate = new Promise<void>((resolve) => {
    releaseAlgolia = resolve;
  });
  let childReadStarted = false;
  let firebaseCalls = 0;

  globalThis.fetch = async (input) => {
    const url = String(input);
    if (url.includes("algolia")) {
      // Algolia waits until child readTree starts; a sequential implementation would deadlock.
      await algoliaGate;
      // Simulate Algolia miss so storyIdFor must walk Firebase parents using reserved budget.
      return new Response("", { status: 404 });
    }
    firebaseCalls += 1;
    const id = Number(/\/item\/(\d+)\.json$/.exec(url)?.[1]);
    if (id >= 500 && !childReadStarted) {
      childReadStarted = true;
      releaseAlgolia();
    }
    return Response.json(items[id] ?? null);
  };

  const thread = await fetchHnThread(3);
  assert.equal(childReadStarted, true);
  assert.equal(thread.story.id, 1);
  assert.equal(thread.focus, 3);
  assert.equal(firebaseCalls, MAX_FIREBASE_ITEMS);
  // Resumed readTree uses the remaining budget after the 2 parent hops (1 focus + 2 hops + 37 replies = 40).
  assert.equal(thread.comments[0].replies.length, MAX_FIREBASE_ITEMS - 3);
});

test("large story whose readTree finishes whole tree discards prefetched Algolia response", async () => {
  const items: Record<number, object> = {
    1: { id: 1, type: "story", by: "pg", time: 10, title: "Stale count", descendants: 100, kids: [2, 3] },
    2: { id: 2, type: "comment", by: "a", time: 11, text: "firebase 2", parent: 1 },
    3: { id: 3, type: "comment", by: "b", time: 12, text: "firebase 3", parent: 1 },
  };
  serve(items, {
    1: {
      id: 1,
      children: [
        { id: 99, type: "comment", author: "stale", created_at_i: 99, text: "algolia", children: [] },
      ],
    },
  });

  const thread = await fetchHnThread(1);
  assert.deepEqual(ids(thread.comments), [2, 3]);
  assert.equal(thread.comments[0].html, "<p>firebase 2");
});

test("Algolia and the full Firebase reply batch overlap after the story loads", async () => {
  const pending = new Set<string>();
  let overlapping: string[] = [];
  const kids = Array.from({ length: MAX_FIREBASE_ITEMS + 2 }, (_, index) => 200 + index);
  const items: Record<number, object> = {
    1: { id: 1, type: "story", by: "pg", time: 10, title: "Timed", descendants: 50, kids },
  };
  for (const id of kids) {
    items[id] = { id, type: "comment", by: "u", time: id, text: "t", parent: 1 };
  }
  const algoliaTree = {
    id: 1,
    children: kids.map((id) => ({ id, type: "comment", author: "u", created_at_i: id, text: "t", children: [] })),
  };

  globalThis.fetch = async (input) => {
    const url = String(input);
    pending.add(url);
    // Let every request scheduled in this turn start before returning any response.
    await new Promise<void>((resolve) => setImmediate(resolve));
    if (pending.size > overlapping.length) {
      overlapping = [...pending];
    }
    pending.delete(url);
    if (url.includes("algolia")) {
      return Response.json(algoliaTree);
    }
    const id = Number(/\/item\/(\d+)\.json$/.exec(url)?.[1]);
    return Response.json(items[id] ?? null);
  };

  const thread = await fetchHnThread(1);
  assert.equal(thread.comments.length, kids.length);
  assert.equal(overlapping.length, MAX_FIREBASE_ITEMS);
  assert.equal(overlapping.filter((url) => url.includes("algolia")).length, 1);
  for (const id of kids.slice(0, MAX_FIREBASE_ITEMS - 1)) {
    assert.ok(overlapping.some((url) => url.endsWith(`/item/${id}.json`)), `missing concurrent reply ${id}`);
  }
});


test("fetches Hacker News poll parts and excludes dead or deleted options", async () => {
  serve({
    100: {
      id: 100,
      type: "poll",
      by: "pg",
      time: 10,
      title: "Poll: Favorite editor?",
      text: "Vote below.",
      score: 45,
      descendants: 1,
      parts: [101, 102, 103, 104],
      kids: [105],
    },
    101: { id: 101, type: "pollopt", poll: 100, text: "Vim &amp; Neovim", score: 120 },
    102: { id: 102, type: "pollopt", poll: 100, text: "<i>Emacs</i>", score: 85 },
    103: { id: 103, type: "pollopt", poll: 100, text: "Spam option", score: 10, dead: true },
    104: { id: 104, type: "pollopt", poll: 100, deleted: true },
    105: { id: 105, type: "comment", by: "a", time: 11, text: "Vim!", parent: 100 },
  });

  const thread = await fetchHnThread(100);
  assert.equal(thread.story.type, "poll");
  assert.deepEqual(thread.story.poll, {
    choices: [
      { label: "Vim & Neovim", votes: 120 },
      { label: "Emacs", votes: 85 },
    ],
    totalVotes: 205,
  });
  assert.equal(isPoll(thread.story.poll), true);
  assert.deepEqual(ids(thread.comments), [105]);

  const altOptions: AltOptions = {
    isCensorUsernames: false,
    isCensorSubreddits: false,
    postBody: "full",
    bodySnippet: null,
    showFullText: true,
    showParentPost: true,
    showCommunityNote: true,
    showQuotedPost: true,
    hiddenMedia: [],
  };
  const alt = hnAltText(thread.story, thread.comments, altOptions);
  assert.ok(alt.text.includes("pg posted a poll on Hacker News"));
  assert.ok(alt.text.includes("Poll: Vim & Neovim (120 points), Emacs (85 points); 205 points total."));
});

test("resolves a direct pollopt link to its parent poll story", async () => {
  serve({
    200: {
      id: 200,
      type: "poll",
      by: "pg",
      time: 10,
      title: "Poll: Tabs or spaces?",
      score: 30,
      descendants: 1,
      parts: [201, 202],
      kids: [203],
    },
    201: { id: 201, type: "pollopt", poll: 200, text: "Tabs", score: 15 },
    202: { id: 202, type: "pollopt", poll: 200, text: "Spaces", score: 25 },
    203: { id: 203, type: "comment", by: "b", time: 12, text: "Tabs", parent: 200 },
    299: { id: 299, type: "pollopt", poll: 999, text: "Orphan", score: 1 },
  });

  const thread = await fetchHnThread(201);
  assert.equal(thread.story.id, 200);
  assert.equal(thread.focus, undefined);
  assert.deepEqual(thread.story.poll, {
    choices: [
      { label: "Tabs", votes: 15 },
      { label: "Spaces", votes: 25 },
    ],
    totalVotes: 40,
  });
  assert.deepEqual(ids(thread.comments), [203]);

  await assert.rejects(
    fetchHnThread(299),
    (error) => error instanceof UpstreamError && error.status === 404
  );
});

test("caps poll option fetches within MAX_FIREBASE_ITEMS and falls back to Algolia for comments", async () => {
  const parts = Array.from({ length: MAX_POLL_OPTIONS + 10 }, (_, index) => 500 + index);
  const kids = Array.from({ length: MAX_FIREBASE_ITEMS }, (_, index) => 1000 + index);
  const items: Record<number, object> = {
    300: {
      id: 300,
      type: "poll",
      by: "pg",
      time: 10,
      title: "Huge poll",
      score: 99,
      descendants: kids.length,
      parts,
      kids,
    },
  };
  for (const id of parts) {
    items[id] = { id, type: "pollopt", poll: 300, text: `Option ${id}`, score: 1 };
  }
  for (const id of kids) {
    items[id] = { id, type: "comment", by: "u", time: id, text: "c", parent: 300 };
  }
  const calls = serve(items, {
    300: {
      id: 300,
      children: kids.map((id) => ({
        id,
        type: "comment",
        author: "u",
        created_at_i: id,
        text: "c",
        children: [],
      })),
    },
  });

  const thread = await fetchHnThread(300);
  assert.equal(thread.story.poll?.choices.length, MAX_POLL_OPTIONS);
  assert.equal(thread.story.poll?.isPartial, true);
  assert.equal(thread.story.poll?.totalVotes, undefined);
  assert.deepEqual(pollDisplay(thread.story.poll!), {
    isPartial: true,
    total: undefined,
    showResults: false,
    maxVotes: 0,
  });
  const alt = hnAltText(thread.story, [], {
    isCensorUsernames: false,
    isCensorSubreddits: false,
    postBody: "full",
    bodySnippet: null,
    showFullText: true,
    showParentPost: true,
    showCommunityNote: true,
    showQuotedPost: true,
    hiddenMedia: [],
  });
  assert.ok(!alt.text.includes("points total"));
  assert.ok(alt.text.includes("partial results"));
  assert.equal(thread.comments.length, kids.length);
  assert.ok(calls.filter((url) => url.includes("firebaseio")).length <= MAX_FIREBASE_ITEMS);
  assert.equal(calls.filter((url) => url.includes("algolia")).length, 1);
});

test("marks HN poll as partial and suppresses totals when an option fails to load", async () => {
  const items: Record<number, object | null> = {
    400: {
      id: 400,
      type: "poll",
      by: "pg",
      time: 10,
      title: "Poll: Missing option?",
      score: 20,
      descendants: 0,
      parts: [401, 402, 403],
    },
    401: { id: 401, type: "pollopt", poll: 400, text: "Option A", score: 60 },
    402: { id: 402, type: "pollopt", poll: 400, text: "Option B", score: 40 },
    // 403 is missing (null)
  };
  serve(items);

  const missingThread = await fetchHnThread(400);
  assert.deepEqual(missingThread.story.poll, {
    choices: [
      { label: "Option A", votes: 60 },
      { label: "Option B", votes: 40 },
    ],
    isPartial: true,
  });
  assert.equal(isPoll(missingThread.story.poll), true);
  assert.deepEqual(pollDisplay(missingThread.story.poll!), {
    isPartial: true,
    total: undefined,
    showResults: false,
    maxVotes: 0,
  });

  const alt = hnAltText(missingThread.story, [], {
    isCensorUsernames: false,
    isCensorSubreddits: false,
    postBody: "full",
    bodySnippet: null,
    showFullText: true,
    showParentPost: true,
    showCommunityNote: true,
    showQuotedPost: true,
    hiddenMedia: [],
  });
  assert.ok(
    alt.text.includes("Poll: Option A (60 points), Option B (40 points); partial results."),
  );
  assert.ok(!alt.text.includes("100 points total"));

  // Also verify HTTP 500 on one option degrades to partial results instead of failing.
  globalThis.fetch = async (input) => {
    const url = String(input);
    const id = Number(/\/item\/(\d+)\.json$/.exec(url)?.[1]);
    if (id === 403) {
      return new Response("", { status: 500 });
    }
    return Response.json(items[id] ?? null);
  };
  const errorThread = await fetchHnThread(400);
  assert.equal(errorThread.story.poll?.isPartial, true);
  assert.equal(errorThread.story.poll?.totalVotes, undefined);
  assert.equal(errorThread.story.poll?.choices.length, 2);
});

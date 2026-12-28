import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { afterEach, test } from "node:test";

import { hnAltText, redditAltText, xAltText, type AltOptions } from "../src/lib/altText.ts";
import { shownHnComments } from "../src/lib/hnData.ts";
import { parseRawThread, sortComments, type RawThread } from "../src/lib/redditData.ts";
import {
  clearSanitizeCache,
  sanitizeHtml,
  setSanitizerForTest,
} from "../src/lib/sanitizeHtml.ts";
import { shownComments, shownXReplies } from "../src/lib/shownThread.ts";
import { STYLE_DEFAULTS } from "../src/lib/styleCode.ts";
import type { HnComment, HnThread } from "../src/types/hn.ts";
import type { XPost } from "../src/types/x.ts";

const altOptions: AltOptions = {
  isCensorUsernames: false,
  isCensorSubreddits: false,
  postBody: "full",
  bodySnippet: null,
  showFullText: true,
  showParentPost: false,
  showCommunityNote: false,
  showQuotedPost: false,
  hiddenMedia: [],
};

afterEach(() => {
  setSanitizerForTest(null);
});

test("sanitizeHtml memoizes unique HTML strings and skips empty strings", () => {
  let calls = 0;
  setSanitizerForTest((html) => {
    calls++;
    return html.replace(/<script[\s\S]*?<\/script>/gi, "");
  });

  assert.equal(sanitizeHtml(""), "");
  assert.equal(calls, 0);

  const first = sanitizeHtml("<p>Hello</p><script>alert(1)</script>");
  const second = sanitizeHtml("<p>Hello</p><script>alert(1)</script>");
  assert.equal(first, "<p>Hello</p>");
  assert.equal(second, "<p>Hello</p>");
  assert.equal(calls, 1);

  sanitizeHtml("<p>Different</p>");
  assert.equal(calls, 2);
});

test("sanitizeHtml uses a bounded cache that does not grow without limit", () => {
  let calls = 0;
  setSanitizerForTest((html) => {
    calls++;
    return html;
  });

  for (let i = 0; i < 600; i++) {
    sanitizeHtml(`<p>comment ${i}</p>`);
  }
  assert.equal(calls, 600);

  // Recent entry is still cached.
  sanitizeHtml("<p>comment 599</p>");
  assert.equal(calls, 600);

  // Oldest entry was evicted once cache exceeded 500 entries.
  sanitizeHtml("<p>comment 0</p>");
  assert.equal(calls, 601);
});

test("1,500-comment Hacker News thread sanitizes only visible story and comments (at most 9 calls)", () => {
  let calls = 0;
  setSanitizerForTest((html) => {
    calls++;
    return html;
  });

  // Build a 1,500-comment HN tree: 300 top-level comments each with 4 nested replies.
  const comments: HnComment[] = [];
  let nextId = 2;
  for (let i = 0; i < 300; i++) {
    const level3: HnComment = {
      id: nextId++,
      by: `user${i}_3`,
      time: 1000 + nextId,
      html: `<p>deep reply ${nextId}</p>`,
      replies: [],
    };
    const level2: HnComment = {
      id: nextId++,
      by: `user${i}_2`,
      time: 1000 + nextId,
      html: `<p>mid reply ${nextId}</p>`,
      replies: [level3],
    };
    const level1: HnComment = {
      id: nextId++,
      by: `user${i}_1`,
      time: 1000 + nextId,
      html: `<p>child reply ${nextId}</p>`,
      replies: [level2],
    };
    const sibling: HnComment = {
      id: nextId++,
      by: `user${i}_sib`,
      time: 1000 + nextId,
      html: `<p>sibling reply ${nextId}</p>`,
      replies: [],
    };
    comments.push({
      id: nextId++,
      by: `user${i}`,
      time: 1000 + nextId,
      html: `<p>top comment ${i}</p>`,
      replies: [level1, sibling],
    });
  }

  const thread: HnThread = {
    story: {
      id: 1,
      type: "story",
      title: "Show HN: Large discussion",
      by: "author",
      time: 1000,
      score: 500,
      comments: 1500,
      html: "<p>Story body text</p>",
    },
    comments,
  };

  // Loading the thread itself performs zero sanitization.
  assert.equal(calls, 0);

  // Render visible tree with default editor limits (topLevelComments=2, commentReplies=1, replyDepth=3).
  const visibleTop = shownHnComments(thread, {
    showComments: true,
    commentSort: "best",
    topLevelComments: Number(STYLE_DEFAULTS.topLevelComments),
  });

  const renderVisible = (node: HnComment, level: number) => {
    sanitizeHtml(node.html);
    if (level < Number(STYLE_DEFAULTS.replyDepth)) {
      for (const reply of node.replies.slice(0, Number(STYLE_DEFAULTS.commentReplies))) {
        renderVisible(reply, level + 1);
      }
    }
  };

  sanitizeHtml(thread.story.html ?? "");
  for (const top of visibleTop) {
    renderVisible(top, 0);
  }

  // At most 1 story body + 2 top-level * (1 + 3 nested) = 9 total calls instead of 1,501.
  assert.ok(calls <= 9, `expected at most 9 sanitize calls, got ${calls}`);
  assert.equal(calls, 9);

  // Generating alt text reuses the memoized results with 0 additional calls.
  hnAltText(thread.story, visibleTop, altOptions);
  assert.equal(calls, 9);
});

test("Bluesky and Mastodon threads with showXReplies=false invoke 0 sanitize calls for hidden replies", () => {
  let calls = 0;
  setSanitizerForTest((html) => {
    calls++;
    return html;
  });

  const makePost = (id: string, text: string): XPost => ({
    id,
    author: { name: `User ${id}`, handle: `user${id}.bsky.social`, isSquare: false, verified: null },
    createdUtc: 1000,
    html: `<p>${text}</p>`,
    likes: 10,
    replies: 0,
    media: [],
  });

  const post = makePost("main", "Main Bluesky post");
  const replies = Array.from({ length: 100 }, (_, i) =>
    makePost(`reply-${i}`, `Hidden reply ${i}`)
  );

  // Default STYLE_DEFAULTS.showXReplies is false.
  assert.equal(STYLE_DEFAULTS.showXReplies, false);
  const shown = STYLE_DEFAULTS.showXReplies ? shownXReplies(replies, "top", 2) : [];
  assert.equal(shown.length, 0);

  // Only the main post is sanitized on render and alt-text generation.
  sanitizeHtml(post.html);
  xAltText(post, shown, altOptions, "bsky");
  assert.equal(calls, 1);
});

test("re-sorting a parsed bookmarklet Reddit thread does not re-parse or re-sanitize viewed comments", () => {
  let calls = 0;
  setSanitizerForTest((html) => {
    calls++;
    return html;
  });

  const rawComments = Array.from({ length: 50 }, (_, i) => ({
    kind: "t1" as const,
    data: {
      id: `c${i}`,
      author: `user${i}`,
      body_html: `&lt;p&gt;Comment body ${i}&lt;/p&gt;`,
      score: i * 10,
      created_utc: 1700000000 + i,
      stickied: false,
      is_submitter: false,
      all_awardings: [],
      replies: "",
    },
  }));

  const rawThread = [
    {
      kind: "Listing",
      data: {
        children: [
          {
            kind: "t3",
            data: {
              id: "post1",
              title: "Large Reddit thread",
              author: "op",
              subreddit: "programming",
              subreddit_name_prefixed: "r/programming",
              selftext_html: "&lt;p&gt;Post body&lt;/p&gt;",
              score: 100,
              num_comments: 50,
              created_utc: 1700000000,
              permalink: "/r/programming/comments/post1/large/",
              is_self: true,
              domain: "self.programming",
              url: "https://www.reddit.com/r/programming/comments/post1/large/",
              all_awardings: [],
            },
          },
        ],
      },
    },
    {
      kind: "Listing",
      data: {
        children: rawComments,
      },
    },
  ] as unknown as RawThread;

  // Step 1: Parse once — zero sanitization during parseRawThread.
  const [submission, parsedComments] = parseRawThread(rawThread);
  assert.equal(calls, 0);

  // Step 2: Sort by "best" and render visible comments + alt text.
  const bestSorted = sortComments(parsedComments, "best");
  const visibleBest = shownComments(bestSorted, {
    showComments: true,
    hideBots: true,
    topLevelComments: 2,
  });
  sanitizeHtml(submission.selftext_html ?? "");
  for (const item of visibleBest) {
    sanitizeHtml(item.body_html);
  }
  redditAltText(submission, visibleBest, [], altOptions);
  const callsAfterBest = calls;
  // Submission title (escaped) + selftext + 2 visible comments = 4 unique strings max.
  assert.ok(callsAfterBest <= 4, `expected <= 4 sanitize calls, got ${callsAfterBest}`);

  // Step 3: Switch sort to "top" and back to "best" using the cached parsed tree.
  const topSorted = sortComments(parsedComments, "top");
  const visibleTop = shownComments(topSorted, {
    showComments: true,
    hideBots: true,
    topLevelComments: 2,
  });
  assert.equal(visibleTop[0].id, "c49");
  for (const item of visibleTop) {
    sanitizeHtml(item.body_html);
  }
  const callsAfterTop = calls;
  assert.equal(callsAfterTop, callsAfterBest + 2);

  // Switching back to "best" re-sorts with ZERO additional sanitize calls.
  const bestAgain = sortComments(parsedComments, "best");
  const visibleBestAgain = shownComments(bestAgain, {
    showComments: true,
    hideBots: true,
    topLevelComments: 2,
  });
  for (const item of visibleBestAgain) {
    sanitizeHtml(item.body_html);
  }
  assert.equal(calls, callsAfterTop);
});

test("altText strips script tags even in non-DOM environments", () => {
  clearSanitizeCache();
  const post: XPost = {
    id: "xss-1",
    author: { name: "Alice", handle: "alice", isSquare: false, verified: null },
    createdUtc: 0,
    html: '<p>Safe text</p><script>alert("xss")</script>',
    likes: 0,
    replies: 0,
    media: [],
  };
  const { text } = xAltText(post, [], altOptions, "x");
  assert.ok(text.includes("Safe text"));
  assert.ok(!text.includes("alert"));
  assert.ok(!text.includes("xss"));
});

test("every {@html} sink in src/components/thread/ is backed by sanitizeHtml, escapeHtml, or redactedHtml", () => {
  const walk = (dir: string): string[] => {
    const out: string[] = [];
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        out.push(...walk(full));
      } else if (full.endsWith(".svelte")) {
        out.push(full);
      }
    }
    return out;
  };

  const files = walk(path.resolve("src/components/thread"));
  let sinkCount = 0;
  for (const file of files) {
    const src = fs.readFileSync(file, "utf8");
    if (!src.includes("{@html")) {
      continue;
    }
    sinkCount++;
    const hasSafeSource =
      src.includes("sanitizeHtml(") ||
      src.includes("escapeHtml(") ||
      src.includes("redactedHtml(");
    assert.ok(
      hasSafeSource,
      `${file} uses {@html} without routing through sanitizeHtml, escapeHtml, or redactedHtml`
    );
  }
  assert.ok(sinkCount >= 7, `expected at least 7 {@html} sinks, found ${sinkCount}`);
});

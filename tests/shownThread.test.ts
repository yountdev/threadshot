import assert from "node:assert/strict";
import { test } from "node:test";

import { shownComments } from "../src/lib/shownThread.ts";
import type { MoreChildren, RedditComment } from "../src/types/reddit.ts";

const makeComment = (id: string, author = "alice"): RedditComment =>
  ({
    type: "comment",
    id,
    name: `t1_${id}`,
    author,
    body_html: `<p>${id}</p>`,
    depth: 0,
    replyTree: [],
    awardCount: 0,
  }) as unknown as RedditComment;

const makeMore = (id: string): MoreChildren => ({
  type: "more",
  id,
  name: `t1_${id}`,
  parent_id: "t3_post",
  depth: 0,
  count: 3,
  children: ["x", "y", "z"],
});

test("shownComments filters MoreChildren stubs before slicing to topLevelComments", () => {
  const comments: (RedditComment | MoreChildren)[] = [
    makeMore("m1"),
    makeComment("c1"),
    makeMore("m2"),
    makeComment("c2"),
    makeComment("c3"),
  ];

  const shown = shownComments(comments, {
    showComments: true,
    hideBots: false,
    topLevelComments: 2,
  });

  assert.deepEqual(
    shown.map((comment) => comment.id),
    ["c1", "c2"]
  );
});

test("shownComments keeps bot filtering and showComments guard intact", () => {
  const comments: (RedditComment | MoreChildren)[] = [
    makeMore("m1"),
    makeComment("bot1", "AutoModerator"),
    makeComment("c1", "alice"),
    makeComment("c2", "bob"),
  ];

  assert.deepEqual(
    shownComments(comments, {
      showComments: true,
      hideBots: true,
      topLevelComments: 2,
    }).map((comment) => comment.id),
    ["c1", "c2"]
  );

  assert.deepEqual(
    shownComments(comments, {
      showComments: false,
      hideBots: false,
      topLevelComments: 2,
    }),
    []
  );
});

import assert from "node:assert/strict";
import { test } from "node:test";

import {
  determineSubmissionType,
  redditImageUrl,
  parseComments,
  parseSubmission,
} from "../src/lib/redditParse.ts";
import type { ListedRawComment, RawComment, RawFlair, RawSubmission } from "../src/types/reddit.ts";

const flairEntry = (kind: "text" | "emoji", value: string): RawFlair[number] =>
  Object.fromEntries([
    ["e", kind],
    [kind === "emoji" ? "u" : "t", value],
  ]) as RawFlair[number];

const submission = (fields: Partial<RawSubmission>) =>
  determineSubmissionType({
    is_self: false,
    is_video: false,
    is_gallery: false,
    ...fields,
  } as RawSubmission);

test("treats Reddit-hosted files as images, including GIFs", () => {
  assert.equal(submission({ url: "https://i.redd.it/abc.png" }), "image");
  assert.equal(submission({ url: "https://i.redd.it/abc.gif" }), "image");
  assert.equal(submission({ url: "https://i.redd.it/abc" }), "image");
  assert.equal(
    submission({ url: "https://preview.redd.it/abc.webp?width=1080" }),
    "image"
  );
  assert.equal(
    submission({ url: "https://i.redd.it/abc.jpg", post_hint: "image" }),
    "image"
  );
});

test("leaves other links external so the preview card is used", () => {
  assert.equal(submission({ url: "https://i.imgur.com/abc.png" }), "external");
  assert.equal(submission({ url: "https://example.com/wiki/png" }), "external");
  assert.equal(
    submission({ url: "https://evil.example/a.jpg", post_hint: "image" }),
    "external"
  );
  assert.equal(submission({ url: "https://v.redd.it/abc" }), "external");
  assert.equal(submission({ url: "http://i.redd.it/abc.png" }), "external");
  assert.equal(submission({ url: "https://[::1" }), "external");
  assert.equal(submission({ url: undefined }), "external");
});

test("keeps self, video, gallery and crosspost ahead of a lookalike URL", () => {
  assert.equal(submission({ is_self: true, url: "https://i.redd.it/a.jpg" }), "self");
  assert.equal(submission({ is_video: true, url: "https://i.redd.it/a.jpg" }), "video");
  assert.equal(
    submission({ is_gallery: true, url: "https://www.reddit.com/gallery/abc" }),
    "album"
  );
  assert.equal(
    submission({
      crosspost_parent: "t3_abc",
      url: "https://www.reddit.com/r/pics/comments/abc/title/",
    }),
    "crosspost"
  );
});

const rawSubmission = (fields: Partial<RawSubmission> = {}): RawSubmission =>
  ({
    id: "post1",
    name: "t3_post1",
    subreddit: "pics",
    subreddit_name_prefixed: "r/pics",
    title: "Hello",
    domain: "self.pics",
    is_self: true,
    is_video: false,
    is_gallery: false,
    locked: false,
    is_original_content: false,
    clicked: false,
    thumbnail: "self",
    author: "alice",
    permalink: "/r/pics/comments/post1/hello/",
    score: 42,
    upvote_ratio: 0.95,
    created: 1700000000,
    created_utc: 1700000000,
    gilded: 0,
    hidden: false,
    saved: false,
    spoiler: false,
    archived: false,
    stickied: false,
    user_reports: [],
    all_awardings: [],
    author_flair_richtext: [],
    author_flair_background_color: "",
    author_flair_text_color: "dark",
    ...fields,
  }) as RawSubmission;

const rawComment = (fields: Partial<RawComment> = {}): RawComment =>
  ({
    id: "c1",
    name: "t1_c1",
    parent_id: "t3_post1",
    subreddit: "pics",
    author: "bob",
    is_submitter: false,
    body_html: "<p>Nice</p>",
    depth: 0,
    permalink: "/r/pics/comments/post1/hello/c1/",
    score: 10,
    upvote_ratio: 1,
    created: 1700000100,
    created_utc: 1700000100,
    gilded: 0,
    hidden: false,
    saved: false,
    spoiler: false,
    archived: false,
    stickied: false,
    user_reports: [],
    all_awardings: [],
    author_flair_richtext: [],
    author_flair_background_color: "",
    author_flair_text_color: "dark",
    ...fields,
  }) as RawComment;

test("parseSubmission parses flairs, transparent post flairs, and award counts", () => {
  const parsed = parseSubmission(
    rawSubmission({
      link_flair_richtext: [
        flairEntry("emoji", "https://emoji.redditmedia.com/star.png"),
        flairEntry("text", " Featured "),
      ],
      link_flair_text_color: "dark",
      link_flair_background_color: "",
      author_flair_richtext: [flairEntry("text", "OP")],
      author_flair_text_color: "light",
      author_flair_background_color: "#333333",
      all_awardings: [
        { name: "gold", count: 2, resized_icons: [], resized_static_icons: [] },
        { name: "silver", count: 3, resized_icons: [], resized_static_icons: [] },
      ],
    })
  );
  assert.equal(parsed.type, "submission");
  assert.equal(parsed.linkType, "self");
  assert.deepEqual(parsed.flair, {
    img: "https://emoji.redditmedia.com/star.png",
    text: "Featured",
    textColor: "dark",
    backgroundColor: undefined,
  });
  assert.deepEqual(parsed.userFlair, {
    img: undefined,
    text: "OP",
    textColor: "light",
    backgroundColor: "#333333",
  });
  assert.equal(parsed.awardCount, 5);
});

test("parseSubmission handles missing all_awardings and empty or image-only flairs", () => {
  const sparse = parseSubmission(
    rawSubmission({
      all_awardings: undefined as unknown as RawSubmission["all_awardings"],
      link_flair_richtext: [flairEntry("text", "   ")],
      link_flair_text_color: "dark",
      link_flair_background_color: "#ff0000",
      author_flair_richtext: [flairEntry("emoji", "https://emoji.redditmedia.com/badge.png")],
    })
  );
  assert.equal(sparse.awardCount, 0);
  assert.equal(sparse.flair, undefined);
  assert.deepEqual(sparse.userFlair, {
    img: "https://emoji.redditmedia.com/badge.png",
    text: "",
    textColor: "dark",
    backgroundColor: undefined,
  });

  const nullAwards = parseSubmission(
    rawSubmission({
      all_awardings: null as unknown as RawSubmission["all_awardings"],
      link_flair_richtext: [flairEntry("text", "News")],
      link_flair_text_color: "light",
      link_flair_background_color: undefined,
    })
  );
  assert.equal(nullAwards.awardCount, 0);
  assert.deepEqual(nullAwards.flair, {
    img: undefined,
    text: "News",
    textColor: "light",
    backgroundColor: undefined,
  });
});

test("parseComments handles nested replies, more stubs, empty replies, and missing awards", () => {
  const listing: ListedRawComment[] = [
    {
      kind: "t1",
      data: rawComment({
        id: "c1",
        all_awardings: undefined as unknown as RawComment["all_awardings"],
        author_flair_richtext: [flairEntry("text", "Helper")],
        replies: {
          kind: "Listing",
          data: {
            modhash: "",
            children: [
              {
                kind: "t1",
                data: rawComment({
                  id: "c2",
                  depth: 1,
                  replies: "" as unknown as RawComment["replies"],
                }),
              },
              {
                kind: "t1",
                data: rawComment({
                  id: "c3",
                  depth: 1,
                  replies: {} as unknown as RawComment["replies"],
                }),
              },
              {
                kind: "more",
                data: {
                  id: "m1",
                  name: "t1_m1",
                  parent_id: "t1_c1",
                  depth: 1,
                  count: 4,
                  children: ["c4"],
                },
              },
            ],
          },
        },
      }),
    },
    {
      kind: "more",
      data: {
        id: "m2",
        name: "t1_m2",
        parent_id: "t3_post1",
        depth: 0,
        count: 2,
        children: ["c5"],
      },
    },
  ];

  const comments = parseComments(listing);
  assert.equal(comments.length, 1);
  assert.equal(comments[0].type, "comment");
  assert.equal(comments[0].id, "c1");
  assert.equal(comments[0].awardCount, 0);
  assert.deepEqual(comments[0].flair, {
    img: undefined,
    text: "Helper",
    textColor: "dark",
    backgroundColor: undefined,
  });
  assert.equal(comments[0].replyTree.length, 2);
  assert.equal(comments[0].replyTree[0].id, "c2");
  assert.deepEqual((comments[0].replyTree[0] as { replyTree: unknown[] }).replyTree, []);
  assert.equal(comments[0].replyTree[1].id, "c3");
  assert.deepEqual((comments[0].replyTree[1] as { replyTree: unknown[] }).replyTree, []);
});


test("redditImageUrl falls back to Reddit-hosted preview for external image hosts", () => {
  assert.equal(
    redditImageUrl({ url: "https://i.redd.it/abc.jpg" }),
    "https://i.redd.it/abc.jpg"
  );
  assert.equal(
    redditImageUrl({ url: "/sample/photo.jpg" }),
    "/sample/photo.jpg"
  );
  assert.equal(
    redditImageUrl({
      url: "https://i.imgur.com/abc.jpg",
      preview: {
        images: [{ source: { url: "https://external-preview.redd.it/xyz.jpg", width: 800, height: 600 } }],
      },
    }),
    "https://external-preview.redd.it/xyz.jpg"
  );
  assert.equal(
    redditImageUrl({
      url: "https://i.imgur.com/abc.jpg",
      preview: {
        images: [{ source: { url: "https://i.imgur.com/preview.jpg", width: 800, height: 600 } }],
      },
    }),
    undefined
  );
  assert.equal(redditImageUrl({ url: "https://i.imgur.com/abc.jpg" }), undefined);
});

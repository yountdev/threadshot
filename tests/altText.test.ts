import assert from "node:assert/strict";
import { test } from "node:test";

import {
  ALT_TEXT_MAX,
  hnAltText,
  exportFileName,
  htmlToText,
  redditAltText,
  slugify,
  xAltText,
  type AltOptions,
} from "../src/lib/altText.ts";
import type { HnComment, HnStory } from "../src/types/hn.ts";
import type { RedditComment, RedditSubmission } from "../src/types/reddit.ts";
import type { XPost } from "../src/types/x.ts";

const options: AltOptions = {
  isCensorUsernames: false,
  isCensorSubreddits: false,
  postBody: "full",
  bodySnippet: null,
  showFullText: true,
  showParentPost: true,
  showCommunityNote: true,
  hiddenMedia: [],
};

const xPost = (overrides: Partial<XPost> = {}): XPost => ({
  id: "1",
  author: {
    name: "Elon Musk",
    handle: "elonmusk",
    isSquare: false,
    verified: "blue",
  },
  createdUtc: 0,
  html: "<p>Rockets are hard &amp; fun</p>",
  likes: 0,
  replies: 0,
  media: [],
  ...overrides,
});

const submission = (overrides: Partial<RedditSubmission> = {}) =>
  ({
    title: "Look at this launch",
    subreddit: "space",
    subreddit_name_prefixed: "r/space",
    author: "bob",
    linkType: "self",
    selftext_html: "<p>Thanks u/alice for the tip</p>",
    domain: "self.space",
    ...overrides,
  }) as RedditSubmission;

const comment = (author: string, body: string) =>
  ({ author, body_html: `<p>${body}</p>` }) as RedditComment;

test("html becomes plain text with entities decoded", () => {
  assert.equal(
    htmlToText("<p>a &amp; b</p><p>c&#39;s &#x1F680;</p>"),
    "a & b\nc's 🚀",
  );
});

test("an X post names its author, quotes its text and lists media", () => {
  const { text, slug } = xAltText(
    xPost({
      media: [
        { type: "photo", url: "a", width: 1, height: 1 },
        { type: "photo", url: "b", width: 1, height: 1 },
        { type: "video", url: "c", width: 1, height: 1 },
      ],
    }),
    [],
    options,
  );
  assert.equal(
    text,
    "Screenshot of a post on X by Elon Musk (@elonmusk): “Rockets are hard & fun”. Shows 2 photos and a video.",
  );
  assert.equal(slug, "elonmusk-rockets-are-hard-fun");
});

test("hidden media is left out", () => {
  const { text } = xAltText(
    xPost({ media: [{ type: "gif", url: "a", width: 1, height: 1 }] }),
    [],
    { ...options, hiddenMedia: ["a"] },
  );
  assert.ok(!text.includes("GIF"));
});

test("redacted X names never reach the alt text or file name", () => {
  const post = xPost({
    html: "<p>@spacex nailed it</p>",
    parent: xPost({
      id: "0",
      author: {
        name: "Gwynne",
        handle: "gwynne",
        isSquare: false,
        verified: null,
      },
    }),
    quoted: xPost({
      id: "2",
      author: { name: "NASA", handle: "nasa", isSquare: false, verified: null },
    }),
  });
  const replies = [
    xPost({
      id: "3",
      author: { name: "Fan", handle: "fan99", isSquare: false, verified: null },
    }),
  ];
  const { text, slug } = xAltText(post, replies, {
    ...options,
    isCensorUsernames: true,
  });
  for (const name of [
    "Elon",
    "elonmusk",
    "spacex",
    "gwynne",
    "Gwynne",
    "nasa",
    "NASA",
    "fan99",
  ]) {
    assert.ok(!text.includes(name), `${name} leaked into: ${text}`);
    assert.ok(
      !slug.includes(name.toLowerCase()),
      `${name} leaked into ${slug}`,
    );
  }
  assert.match(text, /\[redacted\] nailed it/);
  assert.match(text, /a redacted account/);
  assert.equal(slug, "nailed-it");
});

test("a snippet replaces the X post text, and off leaves it out", () => {
  const snippet = xAltText(xPost(), [], {
    ...options,
    postBody: "snippet",
    bodySnippet: "<p>…hard…</p>",
  });
  assert.match(snippet.text, /“…hard…”/);
  const off = xAltText(xPost(), [], { ...options, postBody: "off" });
  assert.equal(off.text, "Screenshot of a post on X by Elon Musk (@elonmusk).");
  assert.equal(off.slug, "elonmusk");
});

test("a Reddit post gives community, author, title, body and comments", () => {
  const { text, slug } = redditAltText(
    submission({ linkType: "image", url: "https://i.redd.it/x.jpg" }),
    [comment("carol", "Wow")],
    [{ key: "https://i.redd.it/x.jpg" }],
    options,
  );
  assert.equal(
    text,
    "Screenshot of a Reddit post in r/space by u/bob, titled “Look at this launch”. The post reads: “Thanks u/alice for the tip”. Shows a photo. Comments below: u/carol: “Wow”.",
  );
  assert.equal(slug, "space-look-at-this-launch");
});

test("redacted Reddit names stay redacted", () => {
  const { text, slug } = redditAltText(
    submission({ title: "Ask r/space and u/bob" }),
    [comment("carol", "Hi u/bob in r/space")],
    [],
    { ...options, isCensorUsernames: true, isCensorSubreddits: true },
  );
  for (const name of ["bob", "alice", "carol", "space"]) {
    assert.ok(!text.includes(name), `${name} leaked into: ${text}`);
    assert.ok(!slug.includes(name), `${name} leaked into ${slug}`);
  }
  assert.equal(slug, "ask-and");
});

test("long text is clipped to the alt text limit", () => {
  const long = "word ".repeat(400);
  const replies = Array.from({ length: 10 }, (_, index) =>
    xPost({ id: String(index), html: `<p>${long}</p>` }),
  );
  const { text } = xAltText(
    xPost({ html: `<p>${long}</p>` }),
    replies,
    options,
  );
  assert.ok(text.length <= ALT_TEXT_MAX);
  assert.ok(!/\bwor…/.test(text));
});

test("slugs are short, safe and keep other scripts", () => {
  assert.equal(slugify("Café / déjà vu: <script>?"), "cafe-deja-vu-script");
  assert.equal(slugify("ロケット 打ち上げ"), "ロケット-打ち上げ");
  assert.equal(slugify("see https://example.com/a?b now"), "see-now");
  assert.ok(slugify("a".repeat(30) + " " + "b".repeat(40)).length <= 60);
  assert.equal(slugify("x".repeat(80)).length, 60);
});

test("file names end with the attribution and never come out empty", () => {
  assert.equal(
    exportFileName("elonmusk-rockets", "png"),
    "elonmusk-rockets-threadshot.png",
  );
  assert.equal(exportFileName("", "gif"), "threadshot.gif");
  assert.equal(exportFileName("!!!", "mp4"), "threadshot.mp4");
});

test("a post on a redacted user's profile hides the profile too", () => {
  const { text, slug } = redditAltText(
    submission({ subreddit: "u_bob", subreddit_name_prefixed: "u/bob" }),
    [],
    [],
    { ...options, isCensorUsernames: true },
  );
  assert.ok(!text.includes("bob"), text);
  assert.ok(!slug.includes("bob"), slug);
});

test("a quote that ends in a full stop gets no second one", () => {
  const { text } = xAltText(xPost({ html: "<p>Done.</p>" }), [], options);
  assert.match(text, /“Done\.”$/);
});

const hnStory = (overrides: Partial<HnStory> = {}): HnStory => ({
  id: 1,
  type: "story",
  title: "Show HN: A tiny rocket simulator",
  by: "pg",
  time: 0,
  score: 10,
  comments: 2,
  url: "https://www.example.com/rockets",
  ...overrides,
});

const hnComment = (overrides: Partial<HnComment> = {}): HnComment => ({
  id: 2,
  by: "dang",
  time: 0,
  html: "<p>Nice &amp; small</p>",
  replies: [],
  ...overrides,
});

test("hnAltText describes the story, link and comments", () => {
  const alt = hnAltText(
    hnStory(),
    [hnComment(), hnComment({ id: 3, by: undefined, html: "" })],
    options,
  );
  assert.equal(
    alt.text,
    "Screenshot of a Hacker News story by pg, titled “Show HN: A tiny rocket simulator”. Links to example.com. Comments below: dang: “Nice & small”; a deleted comment.",
  );
  assert.equal(alt.slug, "show-hn-a-tiny-rocket-simulator");
  assert.equal(
    exportFileName(alt.slug, "png"),
    "show-hn-a-tiny-rocket-simulator-threadshot.png",
  );
});

test("hnAltText leaves out redacted names and a hidden body", () => {
  const story = hnStory({
    type: "job",
    url: undefined,
    html: "<p>We are hiring</p>",
  });
  const alt = hnAltText(story, [hnComment()], {
    ...options,
    isCensorUsernames: true,
    postBody: "off",
  });
  assert.equal(
    alt.text,
    "Screenshot of a Hacker News job post by a redacted user, titled “Show HN: A tiny rocket simulator”. Comments below: a redacted user: “Nice & small”.",
  );
  assert.ok(!alt.text.includes("pg"));
  assert.ok(!alt.text.includes("dang"));
});

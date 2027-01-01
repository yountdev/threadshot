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
  showQuotedPost: true,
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
    "Elon Musk (@elonmusk) posted 2 photos and a video on X: “Rockets are hard & fun.”",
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
  assert.equal(off.text, "Elon Musk (@elonmusk) posted on X.");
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
    "u/bob posted a photo to r/space on Reddit: “Look at this launch.” The post reads: “Thanks u/alice for the tip.” u/carol commented: “Wow.”",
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
    "pg posted a link to example.com on Hacker News: “Show HN: A tiny rocket simulator.” dang commented: “Nice & small.”",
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
    "A job post on Hacker News: “Show HN: A tiny rocket simulator.” A redacted user commented: “Nice & small.”",
  );
  assert.ok(!alt.text.includes("pg"));
  assert.ok(!alt.text.includes("dang"));
});

test("hnAltText censors @ handles in story titles, bodies, comments, and slug", () => {
  const story = hnStory({
    title: "Ask HN: What happened to @pg and @foo-bar@mastodon.social?",
    html: "<p>Ping @dang for details</p>",
  });
  const alt = hnAltText(
    story,
    [hnComment({ html: "<p>CC @tptacek</p>" })],
    {
      ...options,
      isCensorUsernames: true,
    },
  );
  for (const leaked of ["pg", "foo-bar", "mastodon.social", "dang", "tptacek"]) {
    assert.ok(!alt.text.includes(leaked), `${leaked} leaked into alt text: ${alt.text}`);
    assert.ok(!alt.slug.includes(leaked), `${leaked} leaked into slug: ${alt.slug}`);
  }
  assert.match(alt.text, /\[redacted\]/);
});

test("a post that is one quotation reads naturally, with a quoted post named in full", () => {
  const { text } = xAltText(
    xPost({
      author: { name: "James Lucas", handle: "JamesLucasIT", isSquare: false, verified: null },
      html: "<p>&quot;7 years ago today&quot;</p>",
      media: [{ type: "video", url: "v", width: 1, height: 1, duration: 42 }],
      quoted: xPost({
        id: "q",
        author: { name: "COVID-19", handle: "COVID19_disease", isSquare: false, verified: null },
        html: "<p>7 years ago today: A man in Wuhan, China starts feeling ill, becoming the first confirmed case of COVID-19</p>",
      }),
    }),
    [],
    options,
  );
  assert.equal(
    text,
    "James Lucas (@JamesLucasIT) posted a 42-second video on X: “7 years ago today.” It quotes COVID-19 (@COVID19_disease): “7 years ago today: A man in Wuhan, China starts feeling ill, becoming the first confirmed case of COVID-19.”",
  );
});

test("a hidden quoted post is left out", () => {
  const { text } = xAltText(
    xPost({
      html: "<p>Look at this</p>",
      quoted: xPost({
        id: "q",
        html: "<p>Quoted words</p>",
        card: { title: "Hidden Preview", domain: "example.com" },
      }),
    }),
    [],
    { ...options, showQuotedPost: false },
  );
  assert.ok(!text.includes("quotes"));
  assert.ok(!text.includes("Quoted words"));
  assert.ok(!text.includes("example.com"));
  assert.ok(!text.includes("Hidden Preview"));
});

test("a quoted post with a link card mentions its domain and preview title", () => {
  const { text } = xAltText(
    xPost({
      html: "<p>Worth a read</p>",
      quoted: xPost({
        id: "q",
        author: { name: "NASA", handle: "nasa", isSquare: false, verified: null },
        html: "<p>Mission update</p>",
        card: { title: "Artemis II Crew Announcement", domain: "nasa.gov" },
      }),
    }),
    [],
    options,
  );
  assert.equal(
    text,
    "Elon Musk (@elonmusk) posted on X: “Worth a read.” It quotes NASA (@nasa), who posted a link to nasa.gov: “Mission update.” The link preview reads “Artemis II Crew Announcement.”",
  );
});

test("a quoted link card without a domain falls back to a link and omits empty titles", () => {
  const withTitle = xAltText(
    xPost({
      html: "<p>Check this out</p>",
      quoted: xPost({
        id: "q",
        author: { name: "NASA", handle: "nasa", isSquare: false, verified: null },
        html: "",
        card: { title: "Launch Schedule", domain: "" },
      }),
    }),
    [],
    options,
  );
  assert.equal(
    withTitle.text,
    "Elon Musk (@elonmusk) posted on X: “Check this out.” It quotes NASA (@nasa), who posted a link. The link preview reads “Launch Schedule.”",
  );

  const withoutTitle = xAltText(
    xPost({
      html: "<p>Check this out</p>",
      quoted: xPost({
        id: "q",
        author: { name: "NASA", handle: "nasa", isSquare: false, verified: null },
        html: "",
        card: { title: "   ", domain: "" },
      }),
    }),
    [],
    options,
  );
  assert.equal(
    withoutTitle.text,
    "Elon Musk (@elonmusk) posted on X: “Check this out.” It quotes NASA (@nasa), who posted a link.",
  );
});

test("a quoted post with both media and a link card prefers media", () => {
  const { text } = xAltText(
    xPost({
      html: "<p>Look</p>",
      quoted: xPost({
        id: "q",
        author: { name: "NASA", handle: "nasa", isSquare: false, verified: null },
        html: "<p>Lift off</p>",
        media: [{ type: "photo", url: "p", width: 1, height: 1 }],
        card: { title: "Ignored Preview", domain: "nasa.gov" },
      }),
    }),
    [],
    options,
  );
  assert.equal(
    text,
    "Elon Musk (@elonmusk) posted on X: “Look.” It quotes NASA (@nasa), who posted a photo: “Lift off.”",
  );
});

test("replies, parents, notes and the author's own picture descriptions", () => {
  const { text } = xAltText(
    xPost({
      html: "<p>Fourth try</p>",
      media: [{ type: "photo", url: "p", width: 1, height: 1, alt: "A dovetailed drawer on a bench" }],
      parent: xPost({ id: "0", author: { name: "Sharp Chisel", handle: "sharp", isSquare: false, verified: null }, html: "<p>Show us</p>" }),
      communityNote: "<p>Not the first try</p>",
    }),
    [xPost({ id: "r", author: { name: "Fan", handle: "fan99", isSquare: false, verified: null }, html: "<p>Nice!</p>" })],
    options,
  );
  assert.equal(
    text,
    "Sharp Chisel (@sharp) posted on X: “Show us.” Elon Musk (@elonmusk) replied with a photo: “Fourth try.” Photo description: A dovetailed drawer on a bench. A Community Note adds: “Not the first try.” Fan (@fan99) replied: “Nice!”",
  );
});

test("poll alt text handles choices, vote counts, zero votes, and hidden post bodies", () => {
  const xZero = xAltText(
    xPost({
      html: "<p>Pick one</p>",
      poll: {
        choices: [{ label: "Alpha", votes: 0 }, { label: "Beta", votes: 0 }],
        totalVotes: 0,
      },
    }),
    [],
    { ...options, postBody: "off" },
  );
  assert.equal(
    xZero.text,
    "Elon Musk (@elonmusk) posted a poll on X. Poll: Alpha (0 votes), Beta (0 votes).",
  );

  const hnPoll = hnAltText(
    hnStory({
      type: "poll",
      url: undefined,
      title: "Poll: Best language?",
      html: "<p>Context</p>",
      poll: {
        choices: [{ label: "Rust", votes: 12 }, { label: "Go" }],
        totalVotes: 12,
      },
    }),
    [],
    { ...options, postBody: "off" },
  );
  assert.equal(
    hnPoll.text,
    "pg posted a poll on Hacker News: “Poll: Best language?” Poll: Rust (12 points), Go; 12 points total.",
  );

  const partialPoll = xAltText(
    xPost({
      html: "<p>Partial poll</p>",
      poll: {
        choices: [{ label: "A", votes: 60 }, { label: "B", votes: 40 }],
        status: "Final results",
        isPartial: true,
      },
    }),
    [],
    options,
  );
  assert.equal(
    partialPoll.text,
    "Elon Musk (@elonmusk) posted a poll on X: “Partial poll.” Poll: A (60 votes), B (40 votes); partial results.",
  );
});

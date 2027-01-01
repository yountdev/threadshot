import assert from "node:assert/strict";
import { afterEach, test } from "node:test";

import { applyCensoring } from "../src/lib/censorText.ts";
import { bskyRefFrom, editorTargetFor, editorTargetInText } from "../src/lib/links.ts";
import { canonicalSourceUrl } from "../src/server/historyCore.ts";
import {
  BSKY_ACTOR,
  bskyHtml,
  fetchBskyThread,
  MAX_REPLIES,
  parseBskyParams,
  postOf,
  threadOf,
  type PostView,
  type ThreadNode,
} from "../src/server/bsky.ts";
import { UpstreamError } from "../src/server/upstream.ts";

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

const THREAD = "app.bsky.feed.defs#threadViewPost";

const author = (handle: string, extra: object = {}) => ({
  did: `did:plc:${handle.split(".")[0]}`,
  handle,
  displayName: handle.split(".")[0].toUpperCase(),
  avatar: `https://cdn.bsky.app/img/avatar/plain/did:plc:x/${handle}`,
  ...extra,
});

const view = (rkey: string, handle: string, text: string, extra: Partial<PostView> = {}): PostView => ({
  uri: `at://did:plc:${handle.split(".")[0]}/app.bsky.feed.post/${rkey}`,
  author: author(handle),
  record: { text, createdAt: "2026-11-30T10:00:00.000Z" },
  indexedAt: "2026-11-30T10:00:01.000Z",
  likeCount: 5,
  replyCount: 2,
  repostCount: 1,
  ...extra,
});

const node = (post: PostView, extra: Partial<ThreadNode> = {}): ThreadNode => ({
  $type: THREAD,
  post,
  ...extra,
});

test("bskyHtml links facets by UTF-8 byte offsets and escapes the rest", () => {
  const text = "héllo 👋 @bob.bsky.social <b>\n\nsee example.com";
  const bytes = new TextEncoder().encode(text);
  const at = (part: string) => new TextEncoder().encode(text.slice(0, text.indexOf(part))).length;
  const mention = { start: at("@bob"), end: at("@bob") + "@bob.bsky.social".length };
  const link = { start: at("example.com"), end: bytes.length };
  const html = bskyHtml(text, [
    {
      index: { byteStart: mention.start, byteEnd: mention.end },
      features: [{ $type: "app.bsky.richtext.facet#mention" }],
    },
    {
      index: { byteStart: link.start, byteEnd: link.end },
      features: [{ $type: "app.bsky.richtext.facet#link" }],
    },
    // Out of range and overlapping facets are dropped.
    { index: { byteStart: 2, byteEnd: 9999 }, features: [{ $type: "app.bsky.richtext.facet#link" }] },
    { index: { byteStart: mention.start + 1, byteEnd: mention.end }, features: [{ $type: "app.bsky.richtext.facet#tag" }] },
  ]);
  assert.equal(
    html,
    "<p>héllo 👋 <a>@bob.bsky.social</a> &lt;b&gt;</p><p>see <a>example.com</a></p>",
  );
});

test("bskyHtml keeps single line breaks and ignores empty text", () => {
  assert.equal(bskyHtml("one\ntwo"), "<p>one<br>two</p>");
  assert.equal(bskyHtml(undefined), "");
});

test("threadOf maps the post, parents, images with alt text and a quote", () => {
  const root = view("3main", "alice.bsky.social", "Main post", {
    embed: {
      $type: "app.bsky.embed.recordWithMedia#view",
      media: {
        $type: "app.bsky.embed.images#view",
        images: [
          {
            thumb: "https://cdn.bsky.app/img/feed_thumbnail/plain/a.jpg",
            fullsize: "https://cdn.bsky.app/img/feed_fullsize/plain/a.jpg",
            alt: " A dog ",
            aspectRatio: { width: 4, height: 3 },
          },
        ],
      },
      record: {
        record: {
          $type: "app.bsky.embed.record#viewRecord",
          uri: "at://did:plc:carol/app.bsky.feed.post/3quote",
          author: author("carol.bsky.social"),
          value: { text: "Quoted", createdAt: "2026-11-29T10:00:00.000Z" },
          indexedAt: "2026-11-29T10:00:00.000Z",
        },
      },
    },
  });
  const grandparent = node(view("3gp", "dan.example.com", "Top"));
  const parent = node(view("3parent", "bob.bsky.social", "Parent"), { parent: grandparent });
  const thread = threadOf({ thread: node(root, { parent }) });

  assert.equal(thread.post.id, "3main");
  assert.equal(thread.post.author.name, "ALICE");
  assert.equal(thread.post.html, "<p>Main post</p>");
  assert.equal(thread.post.createdUtc, Date.parse("2026-11-30T10:00:00.000Z") / 1000);
  assert.deepEqual(thread.post.media, [
    {
      type: "photo",
      url: "https://cdn.bsky.app/img/feed_fullsize/plain/a.jpg",
      width: 4,
      height: 3,
      alt: "A dog",
    },
  ]);
  assert.equal(thread.post.quoted?.id, "3quote");
  assert.equal(thread.post.quoted?.author.handle, "carol.bsky.social");
  assert.equal(thread.post.replyingTo, "bob.bsky.social");
  assert.equal(thread.post.parent?.id, "3parent");
  assert.equal(thread.post.parent?.parent?.id, "3gp");
  assert.equal(thread.post.parent?.parent?.parent, undefined);
});

test("threadOf turns a link embed into a card and a video into its thumbnail", () => {
  const thread = threadOf({
    thread: node(view("3a", "alice.bsky.social", "Link", {
      embed: {
        $type: "app.bsky.embed.external#view",
        external: { uri: "https://www.example.com/story", title: "A story", thumb: "https://cdn.bsky.app/t.jpg" },
      },
    }), {
      replies: [
        node(view("3v", "bob.bsky.social", "", {
          embed: {
            $type: "app.bsky.embed.video#view",
            thumbnail: "https://video.bsky.app/watch/x/thumbnail.jpg",
            aspectRatio: { width: 16, height: 9 },
          },
        })),
      ],
    }),
  });
  assert.deepEqual(thread.post.card, {
    title: "A story",
    domain: "example.com",
    image: "https://cdn.bsky.app/t.jpg",
  });
  assert.equal(thread.replies[0].media[0].type, "video");
  assert.equal(thread.replies[0].media[0].width, 16);
});

test("threadOf maps Starter Pack, Custom Feed, List, and Labeler embeds to text link cards", () => {
  const thread = threadOf({
    thread: node(
      view("3pack", "alice.bsky.social", "Join this pack", {
        embed: {
          $type: "app.bsky.embed.record#view",
          record: {
            $type: "app.bsky.graph.defs#starterPackViewBasic",
            uri: "at://did:plc:alice/app.bsky.graph.starterpack/3sp",
            creator: author("alice.bsky.social"),
            record: { name: " Web Dev Folks " },
          },
        },
      }),
      {
        replies: [
          node(
            view("3feed", "bob.bsky.social", "Check this feed", {
              embed: {
                $type: "app.bsky.embed.record#view",
                record: {
                  $type: "app.bsky.feed.defs#generatorView",
                  uri: "at://did:plc:bob/app.bsky.feed.generator/science",
                  creator: author("bob.bsky.social"),
                  displayName: "Science",
                },
              },
            }),
          ),
          node(
            view("3list", "carol.bsky.social", "Check this list", {
              embed: {
                $type: "app.bsky.embed.record#view",
                record: {
                  $type: "app.bsky.graph.defs#listView",
                  uri: "at://did:plc:carol/app.bsky.graph.list/3lst",
                  creator: author("carol.bsky.social"),
                  name: "Favorite Photographers",
                },
              },
            }),
          ),
          node(
            view("3labeler", "dan.bsky.social", "Subscribe to this labeler", {
              embed: {
                $type: "app.bsky.embed.record#view",
                record: {
                  $type: "app.bsky.labeler.defs#labelerView",
                  uri: "at://did:plc:mod/app.bsky.labeler.service/self",
                  creator: author("mod.bsky.social", { displayName: "Bluesky Moderation" }),
                },
              },
            }),
          ),
          node(
            view("3hidden", "erin.bsky.social", "Hidden creator pack", {
              embed: {
                $type: "app.bsky.embed.record#view",
                record: {
                  $type: "app.bsky.graph.defs#starterPackViewBasic",
                  uri: "at://did:plc:priv/app.bsky.graph.starterpack/3priv",
                  creator: author("priv.bsky.social", {
                    labels: [{ val: "!no-unauthenticated" }],
                  }),
                  record: { name: "Private Pack" },
                },
              },
            }),
          ),
          node(
            view("3rwm", "frank.bsky.social", "Pack with photo", {
              embed: {
                $type: "app.bsky.embed.recordWithMedia#view",
                media: {
                  $type: "app.bsky.embed.images#view",
                  images: [
                    {
                      fullsize: "https://cdn.bsky.app/img/feed_fullsize/plain/p.jpg",
                      aspectRatio: { width: 3, height: 2 },
                    },
                  ],
                },
                record: {
                  record: {
                    $type: "app.bsky.graph.defs#starterPackViewBasic",
                    uri: "at://did:plc:alice/app.bsky.graph.starterpack/3sp",
                    creator: author("alice.bsky.social"),
                    record: { name: "Web Dev Folks" },
                  },
                },
              },
            }),
          ),
        ],
      },
    ),
  });

  assert.deepEqual(thread.post.card, {
    title: "Web Dev Folks",
    domain: "Starter pack by @alice.bsky.social",
  });
  assert.equal(thread.post.quoted, undefined);

  assert.deepEqual(thread.replies[0].card, {
    title: "Science",
    domain: "Feed by @bob.bsky.social",
  });
  assert.deepEqual(thread.replies[1].card, {
    title: "Favorite Photographers",
    domain: "List by @carol.bsky.social",
  });
  assert.deepEqual(thread.replies[2].card, {
    title: "Bluesky Moderation",
    domain: "Labeler by @mod.bsky.social",
  });
  assert.equal(thread.replies[3].card, undefined);
  assert.equal(thread.replies[4].media.length, 1);
  assert.equal(thread.replies[4].card, undefined);
});

test("threadOf maps Tenor GIF external embeds to gif media with ww/hh dimensions and safe fallbacks", () => {
  const thread = threadOf({
    thread: node(
      view("3gif", "alice.bsky.social", "Look at this", {
        embed: {
          $type: "app.bsky.embed.external#view",
          external: {
            uri: "https://media.tenor.com/abc123AAAAC/cat.gif?ww=480&hh=270",
            title: " Dancing cat ",
            thumb: "https://cdn.bsky.app/img/feed_thumbnail/plain/did:plc:alice/cat@jpeg",
          },
        },
      }),
      {
        replies: [
          node(
            view("3direct", "bob.bsky.social", "Direct fallback", {
              embed: {
                $type: "app.bsky.embed.external#view",
                external: {
                  uri: "https://media.tenor.com/def456/dog.webp",
                  title: "Happy dog",
                },
              },
            }),
          ),
          node(
            view("3mp4", "carol.bsky.social", "MP4 without thumb", {
              embed: {
                $type: "app.bsky.embed.external#view",
                external: {
                  uri: "https://media.tenor.com/ghi789/clip.mp4?ww=320&hh=240",
                  title: "Clip",
                },
              },
            }),
          ),
        ],
      },
    ),
  });

  assert.deepEqual(thread.post.media, [
    {
      type: "gif",
      url: "https://cdn.bsky.app/img/feed_thumbnail/plain/did:plc:alice/cat@jpeg",
      width: 480,
      height: 270,
      alt: "Dancing cat",
    },
  ]);
  assert.equal(thread.post.card, undefined);

  assert.deepEqual(thread.replies[0].media, [
    {
      type: "gif",
      url: "https://media.tenor.com/def456/dog.webp",
      width: 1,
      height: 1,
      alt: "Happy dog",
    },
  ]);
  assert.equal(thread.replies[0].card, undefined);

  assert.deepEqual(thread.replies[1].media, []);
  assert.deepEqual(thread.replies[1].card, {
    title: "Clip",
    domain: "media.tenor.com",
    image: undefined,
  });
});

test("threadOf drops hidden, blocked and signed-in-only replies, and caps the rest", () => {
  const hiddenUri = "at://did:plc:hid/app.bsky.feed.post/3hid";
  const many = Array.from({ length: MAX_REPLIES + 5 }, (_, index) =>
    node(view(`3r${index}`, "fan.bsky.social", `Reply ${index}`)),
  );
  const thread = threadOf({
    thread: node(view("3a", "alice.bsky.social", "Hi"), {
      replies: [
        node({ ...view("3hid", "hid.bsky.social", "Hidden"), uri: hiddenUri }),
        { $type: "app.bsky.feed.defs#blockedPost", blocked: true },
        { $type: "app.bsky.feed.defs#notFoundPost", notFound: true },
        node({
          ...view("3priv", "priv.bsky.social", "Private"),
          author: author("priv.bsky.social", { labels: [{ val: "!no-unauthenticated" }] }),
        }),
        ...many,
      ],
    }),
    threadgate: { record: { hiddenReplies: [hiddenUri] } },
  });
  assert.equal(thread.replies.length, MAX_REPLIES);
  assert.equal(thread.replies[0].id, "3r0");
});

test("threadOf refuses a missing post and a signed-in-only author", () => {
  assert.throws(
    () => threadOf({ thread: { $type: "app.bsky.feed.defs#notFoundPost", notFound: true } }),
    (error) => error instanceof UpstreamError && error.status === 404,
  );
  assert.throws(
    () =>
      threadOf({
        thread: node({
          ...view("3a", "priv.bsky.social", "Hi"),
          author: author("priv.bsky.social", { labels: [{ val: "!no-unauthenticated" }] }),
        }),
      }),
    (error) => error instanceof UpstreamError && error.status === 403,
  );
});

test("a post dated in the future takes the time Bluesky indexed it", () => {
  const thread = threadOf({
    thread: node(view("3a", "alice.bsky.social", "Hi", {
      record: { text: "Hi", createdAt: "2099-01-01T00:00:00.000Z" },
      indexedAt: "2026-11-30T10:00:00.000Z",
    })),
  });
  assert.equal(thread.post.createdUtc, Date.parse("2026-11-30T10:00:00.000Z") / 1000);
});

test("fetchBskyThread asks the AppView once and maps its errors", async () => {
  const urls: string[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    urls.push(String(input));
    return Response.json({ thread: node(view("3a", "alice.bsky.social", "Hi")) });
  }) as typeof fetch;
  const thread = await fetchBskyThread("alice.bsky.social", "3a");
  assert.equal(thread.post.id, "3a");
  assert.equal(urls.length, 1);
  const url = new URL(urls[0]);
  assert.equal(url.hostname, "public.api.bsky.app");
  assert.equal(url.searchParams.get("uri"), "at://alice.bsky.social/app.bsky.feed.post/3a");

  globalThis.fetch = (async () =>
    Response.json({ error: "NotFound", message: "Post not found" }, { status: 400 })) as typeof fetch;
  await assert.rejects(fetchBskyThread("alice.bsky.social", "3a"), (error) =>
    error instanceof UpstreamError && error.status === 404);

  globalThis.fetch = (async () => new Response("down", { status: 503 })) as typeof fetch;
  await assert.rejects(fetchBskyThread("alice.bsky.social", "3a"), (error) =>
    error instanceof UpstreamError && error.status === 502);
});

test("BSKY_ACTOR takes handles and DIDs but not paths or bare words", () => {
  assert.ok(BSKY_ACTOR.test("alice.bsky.social"));
  assert.ok(BSKY_ACTOR.test("did:plc:z72i7hdynmk6r22z27h6tvur"));
  assert.ok(!BSKY_ACTOR.test("alice"));
  assert.ok(!BSKY_ACTOR.test("alice.bsky.social/app"));
});

test("bsky.app links open the editor, with the host swapped too", () => {
  const link = "https://bsky.app/profile/Alice.bsky.social/post/3l6oveex3ii2l";
  assert.deepEqual(editorTargetFor(new URL(link)), {
    platform: "bsky",
    path: "/generate?bsky=alice.bsky.social%2F3l6oveex3ii2l",
  });
  assert.equal(
    bskyRefFrom(new URL("https://threadshot.app/profile/did:plc:abc/post/3xyz")),
    "did:plc:abc/3xyz",
  );
  assert.equal(bskyRefFrom(new URL("https://bsky.app/profile/alice.bsky.social")), null);
  assert.equal(bskyRefFrom(new URL("https://evil.example/profile/a.b/post/3x")), null);
  assert.equal(
    editorTargetInText(`look at this ${link}.`)?.platform,
    "bsky",
  );
});

test("history keeps bsky.app post links in one form", () => {
  assert.deepEqual(
    canonicalSourceUrl("https://bsky.app/profile/Alice.bsky.social/post/3abc?ref=x"),
    { platform: "bsky", url: "https://bsky.app/profile/alice.bsky.social/post/3abc" },
  );
  assert.equal(canonicalSourceUrl("https://bsky.app/profile/alice.bsky.social"), null);
});

test("redacting handles covers Bluesky's dotted handles and still X's", () => {
  const redact = (html: string) =>
    applyCensoring(html, { usernames: false, subreddits: false, handles: true, style: "hide" });
  assert.equal(redact("hi @alice.bsky.social!"), "hi !");
  assert.equal(redact("hi @jack."), "hi .");
  assert.equal(redact("mail a@b.com"), "mail a@b.com");
});

test("bskyHtml returns empty string for whitespace-only text", () => {
  assert.equal(bskyHtml("   \n\t  "), "");
});

test("quoted recordWithMedia preserves external link card and hidden parent suppresses replyingTo", () => {
  const hiddenParent = view("3parent", "hidden.bsky.social", "Hidden", {
    author: author("hidden.bsky.social", { labels: [{ val: "!no-unauthenticated" }] }),
  });
  const root = view("3main", "alice.bsky.social", "Reply", {
    embed: {
      $type: "app.bsky.embed.record#view",
      record: {
        $type: "app.bsky.embed.record#viewRecord",
        uri: "at://did:plc:carol/app.bsky.feed.post/3quote",
        author: author("carol.bsky.social"),
        value: { text: "Quote with card", createdAt: "2026-11-29T10:00:00.000Z" },
        indexedAt: "2026-11-29T10:00:00.000Z",
        embeds: [
          {
            $type: "app.bsky.embed.recordWithMedia#view",
            media: {
              $type: "app.bsky.embed.external#view",
              external: {
                uri: "https://example.com/article",
                title: "Article Title",
              },
            },
          },
        ],
      },
    },
  });
  const mapped = threadOf({ thread: node(root, { parent: node(hiddenParent) }) });
  assert.equal(mapped.post.replyingTo, undefined);
  assert.equal(mapped.post.parent, undefined);
  assert.deepEqual(mapped.post.quoted?.card, {
    title: "Article Title",
    domain: "example.com",
    image: undefined,
  });
});

test("bskyHtml handles null facets, mid-UTF-8 byte offsets, and cross-paragraph facets safely", () => {
  assert.equal(bskyHtml("Hello world", null), "<p>Hello world</p>");

  // 'é' is 2 bytes (0xc3 0xa9), '👋' is 4 bytes. Slicing at byte 1 or inside '👋' must skip the facet without U+FFFD.
  const utf8Text = "é 👋 ok";
  const midEmojiHtml = bskyHtml(utf8Text, [
    { index: { byteStart: 1, byteEnd: 4 }, features: [{ $type: "app.bsky.richtext.facet#link" }] },
    { index: { byteStart: 3, byteEnd: 5 }, features: [{ $type: "app.bsky.richtext.facet#link" }] },
  ]);
  assert.equal(midEmojiHtml, "<p>é 👋 ok</p>");
  assert.equal(midEmojiHtml.includes("\uFFFD"), false);

  // A facet spanning double newlines must close and reopen <a> inside each <p>.
  const crossParagraph = "first\n\nsecond";
  const crossBytes = new TextEncoder().encode(crossParagraph);
  assert.equal(
    bskyHtml(crossParagraph, [
      {
        index: { byteStart: 0, byteEnd: crossBytes.length },
        features: [{ $type: "app.bsky.richtext.facet#link" }],
      },
    ]),
    "<p><a>first</a></p><p><a>second</a></p>",
  );
});

test("postOf handles missing view.record and threadOf maps blocked roots to 403", () => {
  const noRecord = postOf({
    uri: "at://did:plc:alice/app.bsky.feed.post/3empty",
    author: author("alice.bsky.social"),
    indexedAt: "2026-11-30T10:00:01.000Z",
  });
  assert.equal(noRecord.html, "");

  assert.throws(
    () => threadOf({ thread: { $type: "app.bsky.feed.defs#blockedPost" } }),
    (error: unknown) => error instanceof UpstreamError && error.status === 403,
  );
  assert.throws(
    () => threadOf({ thread: { blocked: true } }),
    (error: unknown) => error instanceof UpstreamError && error.status === 403,
  );
});

test("parseBskyParams lowercases mixed-case actor handles", () => {
  assert.deepEqual(
    parseBskyParams(new URLSearchParams({ actor: "Alice.Bsky.Social", rkey: "3abc" })),
    { actor: "alice.bsky.social", rkey: "3abc" },
  );
  assert.equal(parseBskyParams(new URLSearchParams({ actor: "bad", rkey: "3abc" })), null);
});

test("fetchBskyThread rejects non-JSON HTML and oversized responses", async () => {
  globalThis.fetch = (async () =>
    new Response("<html>blocked</html>", {
      status: 200,
      headers: { "Content-Type": "text/html" },
    })) as typeof fetch;
  await assert.rejects(
    fetchBskyThread("alice.bsky.social", "3a"),
    (error: unknown) => error instanceof UpstreamError && error.status === 502,
  );

  let cancelled = false;
  globalThis.fetch = (async () =>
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
        headers: { "Content-Type": "application/json", "Content-Length": String(10 * 1024 * 1024) },
      },
    )) as typeof fetch;
  await assert.rejects(
    fetchBskyThread("alice.bsky.social", "3a"),
    (error: unknown) => error instanceof UpstreamError && error.status === 502,
  );
  assert.equal(cancelled, true);
});

test("bskyHtml trims leading/trailing newlines, drops blank newline paragraphs, and preserves internal line breaks", () => {
  assert.equal(bskyHtml("\nhello"), "<p>hello</p>");
  assert.equal(bskyHtml("hello\n"), "<p>hello</p>");
  assert.equal(bskyHtml("\n\nhello\n\n"), "<p>hello</p>");
  assert.equal(bskyHtml("first\n\n \n \n\nsecond"), "<p>first</p><p>second</p>");
  assert.equal(bskyHtml("a\nb"), "<p>a<br>b</p>");

  const linkedBreak = "a\nb";
  const linkedBytes = new TextEncoder().encode(linkedBreak);
  assert.equal(
    bskyHtml(linkedBreak, [
      {
        index: { byteStart: 0, byteEnd: linkedBytes.length },
        features: [{ $type: "app.bsky.richtext.facet#link" }],
      },
    ]),
    "<p><a>a<br>b</a></p>",
  );
});

test("ignores malformed external card URIs and wraps fetch network failures as 502", async () => {
  const badCardPost = view("3bad", "alice.bsky.social", "Bad link", {
    embed: {
      $type: "app.bsky.embed.external#view",
      external: { uri: "not a valid url", title: "Broken" },
    },
  });
  const mapped = threadOf({ thread: node(badCardPost) });
  assert.equal(mapped.post.card, undefined);

  globalThis.fetch = async () => {
    throw new Error("network down");
  };
  await assert.rejects(
    () => fetchBskyThread("alice.bsky.social", "3bad"),
    (err: unknown) => err instanceof UpstreamError && err.status === 502
  );
});

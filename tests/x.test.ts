import assert from "node:assert/strict";
import { afterEach, test } from "node:test";

import { UpstreamError } from "../src/server/upstream.ts";
import {
  fetchXPost,
  fetchXReplies,
  fetchXTranslation,
  MAX_ANCESTORS,
  MAX_REPLIES,
  translationHtml,
} from "../src/server/x.ts";
import {
  allXPosts,
  needsTranslation,
  translatedNote,
  translateTarget,
  xPostHtml,
} from "../src/lib/xTranslate.ts";
import type { XPost } from "../src/types/x.ts";

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

const respondWith = (body: unknown, status = 200) => {
  globalThis.fetch = async () => Response.json(body, { status });
};

const user = {
  name: "Ines",
  screen_name: "ines",
  profile_image_url_https: "https://pbs.twimg.com/profile_images/1/a_normal.jpg",
  is_blue_verified: true,
};

// X sends text HTML-escaped and counts entity positions in code points of
// that escaped text, so positions are worked out the same way here.
const span = (text: string, part: string, from = 0): [number, number] => {
  const chars = Array.from(text);
  for (let start = from; start < chars.length; start += 1) {
    if (chars.slice(start, start + Array.from(part).length).join("") === part) {
      return [start, start + Array.from(part).length];
    }
  }
  throw new Error(`${part} not in ${text}`);
};

test("builds escaped HTML with entities, media and card links removed", async () => {
  const text = "@bob Hi &lt;b&gt; #tag &amp; see https://t.co/card\n\nhttps://t.co/pic";
  respondWith({
    __typename: "Tweet",
    id_str: "1",
    created_at: "2023-07-25T19:23:35.000Z",
    text,
    display_text_range: [5, Array.from(text).length],
    entities: {
      hashtags: [{ indices: span(text, "#tag"), text: "tag" }],
      user_mentions: [{ indices: span(text, "@bob"), screen_name: "bob" }],
      urls: [{ indices: span(text, "https://t.co/card"), url: "https://t.co/card", display_url: "example.com" }],
      media: [{ indices: span(text, "https://t.co/pic"), url: "https://t.co/pic" }],
    },
    user,
    favorite_count: 5,
    conversation_count: 2,
    card: {
      url: "https://t.co/card",
      binding_values: {
        title: { string_value: "A card" },
        domain: { string_value: "example.com" },
      },
    },
    mediaDetails: [
      {
        type: "photo",
        media_url_https: "https://pbs.twimg.com/media/a.jpg",
        original_info: { width: 800, height: 600 },
      },
    ],
  });
  const post = await fetchXPost("1");
  assert.equal(post.html, "<p>Hi &lt;b&gt; <a>#tag</a> &amp; see</p>");
  assert.equal(post.author.avatar, "https://pbs.twimg.com/profile_images/1/a_400x400.jpg");
  assert.equal(post.author.verified, "blue");
  assert.deepEqual(post.card, { title: "A card", domain: "example.com", image: undefined });
  assert.equal(post.media[0].type, "photo");
  assert.equal(post.createdUtc, 1690313015);
});

test("loads the post from FxTwitter when X refuses", async () => {
  const fxAuthor = {
    name: "Ines",
    screen_name: "ines",
    avatar_url: "https://pbs.twimg.com/profile_images/1/a_200x200.jpg",
    verification: { verified: true, type: "individual" },
  };
  const statuses: Record<string, unknown> = {
    "7": {
      id: "7",
      created_timestamp: 1690313015,
      raw_text: { text: "@bob a long reply", display_text_range: [5, 17], facets: [] },
      author: fxAuthor,
      likes: 3,
      replying_to: { screen_name: "bob", status: "6" },
      card: { url: "https://example.com/", title: "A card", domain: "example.com", image: { url: "https://pbs.twimg.com/card_img/1/c.jpg" } },
      community_note: { text: "Context", entities: [] },
      quote: { id: "5", created_timestamp: 1690313000, raw_text: { text: "quoted", facets: [] }, author: fxAuthor },
      media: {
        all: [
          {
            type: "video",
            url: "https://video.twimg.com/v/1080.mp4",
            thumbnail_url: "https://pbs.twimg.com/thumb/v.jpg",
            width: 1920,
            height: 1080,
            duration: 9.3,
            formats: [
              { url: "https://video.twimg.com/v/pl.m3u8", container: "m3u8" },
              { url: "https://video.twimg.com/v/360.mp4", container: "mp4", bitrate: 832000 },
            ],
          },
        ],
      },
    },
    "6": { id: "6", created_timestamp: 1690312000, raw_text: { text: "parent", facets: [] }, author: { ...fxAuthor, screen_name: "bob" } },
  };
  const asked: string[] = [];
  globalThis.fetch = async (input) => {
    const url = new URL(String(input));
    asked.push(url.hostname);
    if (url.hostname === "cdn.syndication.twimg.com") {
      return Response.json({ error: "Forbidden." }, { status: 403 });
    }
    const id = url.pathname.split("/").pop() ?? "";
    return id in statuses ? Response.json({ status: statuses[id] }) : Response.json({}, { status: 404 });
  };
  const post = await fetchXPost("7");
  assert.equal(post.html, "<p>a long reply</p>");
  assert.equal(post.replyingTo, "bob");
  assert.equal(post.parent?.html, "<p>parent</p>");
  assert.equal(post.quoted?.html, "<p>quoted</p>");
  assert.deepEqual(post.card, { title: "A card", domain: "example.com", image: "https://pbs.twimg.com/card_img/1/c.jpg" });
  assert.equal(post.communityNote?.includes("Context"), true);
  assert.equal(post.media[0].type, "video");
  assert.equal(post.media[0].video, "https://video.twimg.com/v/360.mp4");
  assert.equal(post.media[0].duration, 9.3);
  assert.equal(post.author.verified, "blue");
});

test("loads the post from FxTwitter's status route when its v2 route refuses", async () => {
  const fxAuthor = {
    name: "Ines",
    screen_name: "ines",
    avatar_url: "https://pbs.twimg.com/profile_images/1/a_200x200.jpg",
    verification: { verified: true, type: "individual" },
  };
  const v1Tweets: Record<string, unknown> = {
    "9": {
      id: "9",
      created_timestamp: 1690313015,
      raw_text: { text: "@bob hello there", display_text_range: [5, 16], facets: [] },
      author: fxAuthor,
      replying_to: "bob",
      replying_to_status: "8",
      twitter_card: "summary",
      card: { url: "https://example.com/main", title: "Unconverted main card", domain: "example.com" },
      likes: 4,
      quote: {
        id: "90",
        created_timestamp: 1690313000,
        raw_text: { text: "@carol quoted reply", display_text_range: [7, 19], facets: [] },
        author: fxAuthor,
        replying_to: "carol",
        replying_to_status: "89",
        card: { url: "https://example.com/q", title: "Unconverted quote card", domain: "example.com" },
      },
    },
    "8": {
      id: "8",
      created_timestamp: 1690312900,
      raw_text: { text: "@ann parent one", display_text_range: [5, 15], facets: [] },
      author: { ...fxAuthor, screen_name: "bob" },
      replying_to: "ann",
      replying_to_status: "7",
      quote: {
        id: "80",
        created_timestamp: 1690312850,
        raw_text: { text: "@dan parent quote", display_text_range: [5, 17], facets: [] },
        author: fxAuthor,
        replying_to: "dan",
        replying_to_status: "79",
        card: { url: "https://example.com/pq", title: "Unconverted parent quote card", domain: "example.com" },
      },
    },
    "7": {
      id: "7",
      created_timestamp: 1690312800,
      raw_text: { text: "@eve parent two", display_text_range: [5, 15], facets: [] },
      author: { ...fxAuthor, screen_name: "ann" },
      replying_to: "eve",
      replying_to_status: "6",
    },
    "6": {
      id: "6",
      created_timestamp: 1690312700,
      raw_text: { text: "root post", display_text_range: [0, 9], facets: [] },
      author: { ...fxAuthor, screen_name: "eve" },
    },
  };
  const asked: string[] = [];
  globalThis.fetch = async (input) => {
    const url = new URL(String(input));
    asked.push(url.origin + url.pathname);
    if (url.hostname === "cdn.syndication.twimg.com") {
      return Response.json({ error: "Forbidden." }, { status: 403 });
    }
    if (url.pathname.startsWith("/2/status/")) {
      return Response.json({}, { status: 403 });
    }
    const id = url.pathname.split("/").pop() ?? "";
    return id in v1Tweets
      ? Response.json({ code: 200, tweet: v1Tweets[id] })
      : Response.json({}, { status: 404 });
  };
  const post = await fetchXPost("9");
  assert.equal(post.html, "<p>hello there</p>");
  assert.equal(post.replyingTo, "bob");
  assert.equal(post.author.verified, "blue");
  assert.equal(post.card, undefined);
  assert.equal(post.quoted?.html, "<p>quoted reply</p>");
  assert.equal(post.quoted?.replyingTo, "carol");
  assert.equal(post.quoted?.card, undefined);
  assert.equal(post.parent?.html, "<p>parent one</p>");
  assert.equal(post.parent?.quoted?.html, "<p>parent quote</p>");
  assert.equal(post.parent?.quoted?.replyingTo, "dan");
  assert.equal(post.parent?.quoted?.card, undefined);
  assert.equal(post.parent?.parent?.html, "<p>parent two</p>");
  assert.equal(post.parent?.parent?.parent?.html, "<p>root post</p>");
  assert.deepEqual(asked, [
    "https://cdn.syndication.twimg.com/tweet-result",
    "https://api.fxtwitter.com/2/status/9",
    "https://api.fxtwitter.com/status/9",
    "https://api.fxtwitter.com/status/8",
    "https://api.fxtwitter.com/status/7",
    "https://api.fxtwitter.com/status/6",
  ]);
});

test("carries mid-chain fx_v2 -> fx_v1 fallback to remaining ancestors and resets on next request", async () => {
  const fxAuthor = {
    name: "Ines",
    screen_name: "ines",
    avatar_url: "https://pbs.twimg.com/profile_images/1/a_200x200.jpg",
  };
  let syndicationUp = false;
  const asked: string[] = [];
  globalThis.fetch = async (input) => {
    const url = new URL(String(input));
    asked.push(url.origin + url.pathname);
    if (url.hostname === "cdn.syndication.twimg.com") {
      if (!syndicationUp) {
        return Response.json({ error: "Forbidden." }, { status: 403 });
      }
      return Response.json({
        __typename: "Tweet",
        id_str: "100",
        created_at: "2023-07-25T19:23:35.000Z",
        text: "recovered",
        user,
      });
    }
    if (url.pathname === "/2/status/100") {
      return Response.json({
        status: {
          id: "100",
          created_timestamp: 1690313015,
          raw_text: { text: "main", facets: [] },
          author: fxAuthor,
          replying_to: { screen_name: "bob", status: "99" },
        },
      });
    }
    if (url.pathname.startsWith("/2/status/")) {
      return Response.json({}, { status: 403 });
    }
    if (url.pathname === "/status/99") {
      return Response.json({
        tweet: {
          id: "99",
          created_timestamp: 1690313000,
          raw_text: { text: "parent 1", facets: [] },
          author: fxAuthor,
          replying_to: "ann",
          replying_to_status: "98",
        },
      });
    }
    if (url.pathname === "/status/98") {
      return Response.json({
        tweet: {
          id: "98",
          created_timestamp: 1690312900,
          raw_text: { text: "parent 2", facets: [] },
          author: fxAuthor,
        },
      });
    }
    return Response.json({}, { status: 404 });
  };

  const first = await fetchXPost("100");
  assert.equal(first.html, "<p>main</p>");
  assert.equal(first.parent?.html, "<p>parent 1</p>");
  assert.equal(first.parent?.parent?.html, "<p>parent 2</p>");
  assert.deepEqual(asked, [
    "https://cdn.syndication.twimg.com/tweet-result",
    "https://api.fxtwitter.com/2/status/100",
    "https://api.fxtwitter.com/2/status/99",
    "https://api.fxtwitter.com/status/99",
    "https://api.fxtwitter.com/status/98",
  ]);

  asked.length = 0;
  syndicationUp = true;
  const second = await fetchXPost("100");
  assert.equal(second.html, "<p>recovered</p>");
  assert.equal(asked[0], "https://cdn.syndication.twimg.com/tweet-result");
});

test("falls back from fx_v1 to fx_v2 once for a parent available only on v2", async () => {
  const fxAuthor = {
    name: "Ines",
    screen_name: "ines",
    avatar_url: "https://pbs.twimg.com/profile_images/1/a_200x200.jpg",
  };
  let parentV1Status = 500;
  const asked: string[] = [];
  globalThis.fetch = async (input) => {
    const url = new URL(String(input));
    asked.push(url.origin + url.pathname);
    if (url.hostname === "cdn.syndication.twimg.com") {
      return Response.json({ error: "Forbidden." }, { status: 403 });
    }
    if (url.pathname === "/2/status/200") {
      return Response.json({}, { status: 403 });
    }
    if (url.pathname === "/status/200") {
      return Response.json({
        tweet: {
          id: "200",
          created_timestamp: 1690313015,
          raw_text: { text: "child on v1", facets: [] },
          author: fxAuthor,
          replying_to: "bob",
          replying_to_status: "199",
        },
      });
    }
    if (url.pathname === "/status/199") {
      return Response.json({}, { status: parentV1Status });
    }
    if (url.pathname === "/2/status/199") {
      return Response.json({
        status: {
          id: "199",
          created_timestamp: 1690313000,
          raw_text: { text: "parent on v2", facets: [] },
          author: { ...fxAuthor, screen_name: "bob" },
          replying_to: { screen_name: "ann", status: "198" },
        },
      });
    }
    if (url.pathname === "/2/status/198") {
      return Response.json({
        status: {
          id: "198",
          created_timestamp: 1690312900,
          raw_text: { text: "grandparent on v2", facets: [] },
          author: { ...fxAuthor, screen_name: "ann" },
        },
      });
    }
    return Response.json({}, { status: 404 });
  };

  for (const status of [500, 404]) {
    parentV1Status = status;
    asked.length = 0;
    const post = await fetchXPost("200");
    assert.equal(post.html, "<p>child on v1</p>");
    assert.equal(post.parent?.html, "<p>parent on v2</p>");
    assert.equal(post.parent?.parent?.html, "<p>grandparent on v2</p>");
    assert.deepEqual(asked, [
      "https://cdn.syndication.twimg.com/tweet-result",
      "https://api.fxtwitter.com/2/status/200",
      "https://api.fxtwitter.com/status/200",
      "https://api.fxtwitter.com/status/199",
      "https://api.fxtwitter.com/2/status/199",
      "https://api.fxtwitter.com/2/status/198",
    ]);
  }

  asked.length = 0;
  await assert.rejects(
    fetchXPost("404"),
    (error: unknown) => error instanceof UpstreamError && error.status === 404,
  );
  assert.deepEqual(asked, [
    "https://cdn.syndication.twimg.com/tweet-result",
    "https://api.fxtwitter.com/2/status/404",
    "https://api.fxtwitter.com/status/404",
  ]);
});

test("reports X's refusal when FxTwitter fails too", async () => {
  globalThis.fetch = async (input) =>
    String(input).includes("syndication")
      ? Response.json({}, { status: 403 })
      : Response.json({}, { status: 500 });
  await assert.rejects(
    fetchXPost("8"),
    (error: unknown) => error instanceof UpstreamError && error.status === 502 && /403/.test(error.message),
  );
});

test("keeps emoji intact, since positions count code points", async () => {
  const text = "😀 hi @ann";
  respondWith({
    id_str: "2",
    created_at: "2023-01-01T00:00:00.000Z",
    text,
    display_text_range: [0, Array.from(text).length],
    entities: { user_mentions: [{ indices: span(text, "@ann"), screen_name: "ann" }] },
    user,
  });
  assert.equal((await fetchXPost("2")).html, "<p>😀 hi <a>@ann</a></p>");
});

test("reports deleted and missing posts", async () => {
  respondWith({ __typename: "TweetTombstone" });
  await assert.rejects(fetchXPost("3"), (error: unknown) => error instanceof UpstreamError && error.status === 404);
  respondWith({}, 404);
  await assert.rejects(fetchXPost("4"), (error: unknown) => error instanceof UpstreamError && error.status === 404);
});

test("loads the parent on its own to get the post it quotes", async () => {
  const raw = (id: string, extra = {}) => ({
    id_str: id,
    created_at: "2023-01-01T00:00:00.000Z",
    text: `post ${id}`,
    user,
    ...extra,
  });
  const posts: Record<string, unknown> = {
    "10": raw("10", { parent: raw("11") }),
    "11": raw("11", { quoted_tweet: raw("12") }),
  };
  globalThis.fetch = async (input) => {
    const id = new URL(String(input)).searchParams.get("id") ?? "";
    return Response.json(posts[id] ?? {}, { status: posts[id] ? 200 : 404 });
  };
  const post = await fetchXPost("10");
  assert.equal(post.parent?.quoted?.html, "<p>post 12</p>");

  delete posts["11"];
  const fallback = await fetchXPost("10");
  assert.equal(fallback.parent?.html, "<p>post 11</p>");
  assert.equal(fallback.parent?.quoted, undefined);
});

test("loads the posts above the parent, up to a limit", async () => {
  const raw = (id: string, extra = {}) => ({
    id_str: id,
    created_at: "2023-01-01T00:00:00.000Z",
    text: `post ${id}`,
    user,
    ...extra,
  });
  // Each post, loaded on its own, comes with its parent but not its grandparent.
  const posts: Record<string, unknown> = {};
  for (let id = 20; id < 30; id++) {
    posts[id] = raw(String(id), { parent: raw(String(id + 1)) });
  }
  posts["21"] = raw("21", { parent: raw("22"), quoted_tweet: raw("40") });
  globalThis.fetch = async (input) => {
    const id = new URL(String(input)).searchParams.get("id") ?? "";
    return Response.json(posts[id] ?? {}, { status: posts[id] ? 200 : 404 });
  };

  const chain: string[] = [];
  let post = await fetchXPost("20");
  for (let above = post.parent; above; above = above.parent) {
    chain.push(above.html);
  }
  assert.equal(chain.length, MAX_ANCESTORS);
  assert.deepEqual(chain, ["<p>post 21</p>", "<p>post 22</p>", "<p>post 23</p>"]);
  assert.equal(post.parent?.quoted?.html, "<p>post 40</p>");

  // A grandparent that fails to load still shows, and ends the chain.
  delete posts["22"];
  post = await fetchXPost("20");
  assert.equal(post.parent?.parent?.html, "<p>post 22</p>");
  assert.equal(post.parent?.parent?.parent, undefined);
});

test("ends a long quote, loaded on its own, with an ellipsis", async () => {
  const raw = (id: string, extra = {}) => ({
    id_str: id,
    created_at: "2023-01-01T00:00:00.000Z",
    text: `post ${id} `,
    user,
    ...extra,
  });
  const posts: Record<string, unknown> = {
    "20": raw("20", { quoted_tweet: raw("21") }),
    "21": raw("21", { note_tweet: { id: "1" } }),
  };
  globalThis.fetch = async (input) => {
    const id = new URL(String(input)).searchParams.get("id") ?? "";
    return Response.json(posts[id] ?? {}, { status: posts[id] ? 200 : 404 });
  };
  assert.equal((await fetchXPost("20")).quoted?.html, "<p>post 21…</p>");
});

test("adds a long post's whole text from FxTwitter, keeping the short one", async () => {
  const full = "Long 😀 #tag and @ann then https://t.co/x\n\nEnd";
  const at = (part: string) => span(full, part);
  let isFxUp = true;
  globalThis.fetch = async (input) => {
    const url = new URL(String(input));
    if (url.hostname === "api.fxtwitter.com") {
      if (!isFxUp) return Response.json({}, { status: 500 });
      return Response.json({
        tweet: {
          raw_text: {
            text: full,
            display_text_range: [0, Array.from(full).length],
            facets: [
              { type: "hashtag", indices: at("#tag"), original: "tag" },
              { type: "mention", indices: at("@ann"), original: "ann" },
              { type: "url", indices: at("https://t.co/x"), original: "https://t.co/x", display: "example.com" },
              { type: "media", indices: [0, 4], original: "https://t.co/pic" },
            ],
          },
        },
      });
    }
    return Response.json({
      id_str: "30",
      created_at: "2023-01-01T00:00:00.000Z",
      text: "Long 😀",
      note_tweet: { id: "n" },
      user,
    });
  };
  const post = await fetchXPost("30");
  assert.equal(post.html, "<p>Long 😀…</p>");
  assert.equal(
    post.fullHtml,
    "<p>Long 😀 <a>#tag</a> and <a>@ann</a> then <a>example.com</a></p><p>End</p>"
  );

  isFxUp = false;
  const fallback = await fetchXPost("30");
  assert.equal(fallback.html, "<p>Long 😀…</p>");
  assert.equal(fallback.fullHtml, undefined);
});

test("keeps the full text when escaping made the truncated prefix longer", async () => {
  const full = `${"&".repeat(30)} and then the rest of the note`;
  const truncated = `${"&amp;".repeat(40)}`;
  assert.ok(truncated.length > full.length);
  globalThis.fetch = async (input) => {
    const url = new URL(String(input));
    if (url.hostname === "api.fxtwitter.com") {
      return Response.json({
        tweet: { raw_text: { text: full, display_text_range: [0, Array.from(full).length] } },
      });
    }
    return Response.json({
      id_str: "31",
      created_at: "2023-01-01T00:00:00.000Z",
      text: truncated,
      note_tweet: { id: "n" },
      user,
    });
  };
  const post = await fetchXPost("31");
  assert.equal(post.html.endsWith("…</p>"), true);
  assert.ok(post.fullHtml?.includes("the rest of the note"));
});

test("turns FxTwitter's replies into posts, without their leading mentions", async () => {
  const text = "@op Agreed #yes";
  globalThis.fetch = async (input) => {
    assert.equal(String(input), "https://api.fxtwitter.com/2/conversation/40");
    return Response.json({
      replies: [
        {
          id: "41",
          created_timestamp: 1690313015,
          raw_text: {
            text,
            display_text_range: [4, Array.from(text).length],
            facets: [
              { type: "mention", indices: span(text, "@op"), original: "op" },
              { type: "hashtag", indices: span(text, "#yes"), original: "yes" },
            ],
          },
          author: {
            name: "Ann",
            screen_name: "ann",
            avatar_url: "https://pbs.twimg.com/profile_images/1/a_200x200.jpg",
            verification: { verified: true, type: "business" },
          },
          likes: 9,
          replies: 1,
          media: {
            all: [
              { type: "photo", url: "https://pbs.twimg.com/media/p.jpg?name=orig", width: 4, height: 3 },
              { type: "gif", thumbnail_url: "https://pbs.twimg.com/tweet_video_thumb/g.jpg", width: 2, height: 2 },
            ],
          },
        },
        { id: "42" },
      ],
    });
  };
  const replies = await fetchXReplies("40");
  assert.equal(replies.length, 1);
  const [reply] = replies;
  assert.equal(reply.html, "<p>Agreed <a>#yes</a></p>");
  assert.equal(reply.author.avatar, "https://pbs.twimg.com/profile_images/1/a_400x400.jpg");
  assert.equal(reply.author.verified, "business");
  assert.equal(reply.createdUtc, 1690313015);
  assert.deepEqual(
    reply.media.map(({ type, url }) => [type, url]),
    [
      ["photo", "https://pbs.twimg.com/media/p.jpg"],
      ["gif", "https://pbs.twimg.com/tweet_video_thumb/g.jpg"],
    ]
  );
});

test("keeps reply fan-out to MAX_REPLIES", async () => {
  assert.equal(MAX_REPLIES, 10);
  globalThis.fetch = async () =>
    Response.json({
      replies: Array.from({ length: MAX_REPLIES + 5 }, (_, i) => {
        const text = `reply ${i}`;
        return {
          id: String(100 + i),
          created_timestamp: 1690313015,
          raw_text: { text, display_text_range: [0, Array.from(text).length] },
          author: { name: "Ann", screen_name: "ann" },
        };
      }),
    });
  assert.equal((await fetchXReplies("40")).length, MAX_REPLIES);
});

test("does not ask FxTwitter for a quoted post's full text", async () => {
  const fxCalls: string[] = [];
  globalThis.fetch = async (input) => {
    const url = new URL(String(input));
    if (url.hostname === "api.fxtwitter.com") {
      fxCalls.push(url.pathname);
      return Response.json({});
    }
    const id = url.searchParams.get("id") ?? "";
    if (id === "60") {
      return Response.json({
        id_str: "60",
        created_at: "2023-01-01T00:00:00.000Z",
        text: "main",
        user,
        quoted_tweet: {
          id_str: "61",
          created_at: "2023-01-01T00:00:00.000Z",
          text: "quote short",
          user,
          note_tweet: { id: "n" },
        },
      });
    }
    if (id === "61") {
      return Response.json({
        id_str: "61",
        created_at: "2023-01-01T00:00:00.000Z",
        text: "quote short",
        user,
        note_tweet: { id: "n" },
      });
    }
    return Response.json({}, { status: 404 });
  };
  const post = await fetchXPost("60");
  assert.equal(post.quoted?.html, "<p>quote short…</p>");
  assert.equal(post.quoted?.fullHtml, undefined);
  assert.ok(!fxCalls.some((path) => path.includes("/status/61")));
});

test("adds a Community Note from FxTwitter, with its links marked", async () => {
  const note = "Not quite &amp; 😀 so.\n\nexample.com/a…\nnews.com/b…";
  const at = (part: string): [number, number] => {
    const from = note.indexOf(part);
    return [from, from + part.length];
  };
  let hasNote = true;
  globalThis.fetch = async (input) => {
    if (String(input) === "https://api.fxtwitter.com/2/status/50") {
      return Response.json({
        status: {
          community_note: hasNote
            ? {
                text: note,
                facets: [
                  { type: "url", indices: at("news.com/b…") },
                  { type: "url", indices: at("example.com/a…") },
                  { type: "url", indices: [0, 999] },
                ],
              }
            : null,
        },
      });
    }
    return Response.json({
      id_str: "50",
      created_at: "2023-01-01T00:00:00.000Z",
      text: "Hi",
      user,
    });
  };
  const post = await fetchXPost("50");
  assert.equal(
    post.communityNote,
    "<p>Not quite &amp; 😀 so.</p><p><a>example.com/a…</a><br><a>news.com/b…</a></p>"
  );

  hasNote = false;
  assert.equal((await fetchXPost("50")).communityNote, undefined);
});

test("reads a note in X's own shape", async () => {
  globalThis.fetch = async (input) => {
    if (String(input).includes("fxtwitter")) {
      return new Response("down", { status: 503 });
    }
    return Response.json({
      id_str: "51",
      created_at: "2023-01-01T00:00:00.000Z",
      text: "Hi",
      user,
      birdwatch_pivot: {
        subtitle: {
          text: "See <b> x.com/y",
          entities: [{ fromIndex: 8, toIndex: 15, ref: { type: "TimelineUrl" } }],
        },
      },
    });
  };
  const post = await fetchXPost("51");
  assert.equal(post.communityNote, "<p>See &lt;b&gt; <a>x.com/y</a></p>");
});

test("marks links, mentions and tags in X's translation and drops the card link", () => {
  const html = translationHtml(
    "Hi @bob & #虎に翼 fans, mail a@b.co about #1 or A$AP.\n\nSee https://www.nhk.jp/long/path/here?cid=1 and https://example.com/a.\nhttps://card.example/x",
    new Map([["https://www.nhk.jp/long/path/here?cid=1", "nhk.jp/long/path…"]]),
    "https://card.example/x"
  );
  assert.equal(
    html,
    "<p>Hi <a>@bob</a> &amp; <a>#虎に翼</a> fans, mail a@b.co about #1 or A$AP.</p><p>See <a>nhk.jp/long/path…</a> and <a>example.com/a</a>.</p>"
  );
});

test("loads X's translation through FxTwitter", async () => {
  let asked = "";
  globalThis.fetch = async (input) => {
    asked = String(input);
    return Response.json({
      tweet: {
        translation: { text: "Hello world https://t.example/card", source_lang: "ja", provider: "grok" },
        card: { url: "https://t.example/card" },
      },
    });
  };
  const translation = await fetchXTranslation("123", "en");
  assert.equal(asked, "https://api.fxtwitter.com/status/123/en");
  assert.deepEqual(translation, { html: "<p>Hello world</p>", from: "ja" });
});

test("reports no translation when X has none", async () => {
  respondWith({ tweet: { text: "hello" } });
  assert.equal(await fetchXTranslation("123", "en"), null);
});

test("keeps the language X detected", async () => {
  respondWith({
    __typename: "Tweet",
    id_str: "9",
    created_at: "2023-07-25T19:23:35.000Z",
    text: "こんにちは",
    lang: "ja",
    user,
  });
  const post = await fetchXPost("9");
  assert.equal(post.lang, "ja");
});

const post = (id: string, lang?: string, extra: Partial<XPost> = {}): XPost => ({
  id,
  lang,
  html: `<p>${id}</p>`,
  createdUtc: 0,
  likes: 0,
  replies: 0,
  media: [],
  author: { name: "A", handle: "a", isSquare: false, verified: null },
  ...extra,
});

test("translates only posts in another language with words in them", () => {
  assert.equal(translateTarget(["en-US", "fr"]), "en");
  assert.equal(translateTarget(["zh-TW"]), "zh-tw");
  assert.equal(translateTarget([]), "en");
  assert.equal(needsTranslation(post("1", "ja"), "en"), true);
  assert.equal(needsTranslation(post("1", "en"), "en"), false);
  assert.equal(needsTranslation(post("1", "und"), "en"), false);
  assert.equal(needsTranslation(post("1", "in"), "id"), false);
  assert.equal(needsTranslation(post("1", "qme"), "en"), false);
  assert.equal(needsTranslation(post("1"), "en"), false);
});

test("shows a translation in place of the text only when switched on", () => {
  const main = post("1", "ja", { fullHtml: "<p>full</p>", quoted: post("2", "ja"), parent: post("3", "de") });
  const translations = new Map([["1", "<p>translated</p>"]]);
  assert.equal(xPostHtml(main, { showFullText: true, showTranslation: false, translations }), "<p>full</p>");
  assert.equal(xPostHtml(main, { showFullText: true, showTranslation: true, translations }), "<p>translated</p>");
  assert.equal(xPostHtml(main.quoted!, { showFullText: true, showTranslation: true, translations }), "<p>2</p>");
  assert.deepEqual(allXPosts(main, [post("4")]).map((item) => item.id), ["1", "2", "3", "4"]);
  assert.deepEqual(allXPosts(main, [], false).map((item) => item.id), ["1", "2"]);
  assert.equal(translationHtml("见 https://example.com/a详情"), "<p>见 <a>example.com/a</a>详情</p>");
});

test("notes the language a shown translation came from", () => {
  const ja = post("1", "ja");
  const translations = new Map([["1", "<p>hi</p>"]]);
  const translatedFrom = new Map([["1", "ja"]]);
  assert.equal(translatedNote(ja, { showFullText: true, showTranslation: true, translations, translatedFrom }), "Translated from Japanese");
  assert.equal(translatedNote(ja, { showFullText: true, showTranslation: false, translations, translatedFrom }), "");
  assert.equal(translatedNote(post("2", "de"), { showFullText: true, showTranslation: true, translations, translatedFrom }), "");
});

test("FxTwitter's escaped raw_text is decoded once in full text and replies", async () => {
  globalThis.fetch = async (input) => {
    const url = String(input);
    if (url.includes("syndication")) {
      return Response.json({
        __typename: "Tweet",
        id_str: "42",
        created_at: "2023-07-25T19:23:35.000Z",
        text: "short…",
        note_tweet: { id: "nt1" },
        user,
      });
    }
    if (url.includes("/2/conversation/")) {
      return Response.json({
        replies: [
          {
            id: "43",
            created_timestamp: 1700000000,
            author: { name: "Bob", screen_name: "bob" },
            raw_text: { text: "Tom &amp; Jerry &lt;3 &quot;hi&quot; it&#39;s &#x1F600; &amp;lt;b&amp;gt;" },
          },
        ],
      });
    }
    return Response.json({
      tweet: {
        raw_text: { text: "Long text: R&amp;D &gt; Q&amp;A &#8212; &bogus; &constructor; done" },
      },
    });
  };
  const fetched = await fetchXPost("42");
  assert.equal(fetched.fullHtml, "<p>Long text: R&amp;D &gt; Q&amp;A \u2014 &amp;bogus; &amp;constructor; done</p>");

  const replies = await fetchXReplies("42");
  assert.equal(replies.length, 1);
  assert.equal(
    replies[0].html,
    "<p>Tom &amp; Jerry &lt;3 &quot;hi&quot; it&#39;s 😀 &amp;lt;b&amp;gt;</p>"
  );

  assert.equal(
    translationHtml("Keep &lt;div&gt; and &amp; literal"),
    "<p>Keep &amp;lt;div&amp;gt; and &amp;amp; literal</p>"
  );
});

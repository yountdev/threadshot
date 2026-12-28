import assert from "node:assert/strict";
import { afterEach, test } from "node:test";

import { xAltText, type AltOptions } from "../src/lib/altText.ts";
import { editorTargetFor, editorTargetInText, mastodonTargetInText } from "../src/lib/links.ts";
import { isPublicHost, mastodonStatusFrom, parseMastodonParam } from "../src/lib/mastodon.ts";
import { pasteActionFor, platformName } from "../src/lib/pasteAnywhere.ts";
import { applyCensoring } from "../src/lib/censorText.ts";
import { canonicalSourceUrl } from "../src/server/historyCore.ts";
import {
  fetchMastodonThread,
  isMastodonMediaUrl,
  isMastodonServer,
  mastodonHtml,
  MAX_MEDIA_URLS,
  mediaUrlsOf,
  rememberMediaUrls,
  threadOf,
  type Verdicts,
} from "../src/server/mastodon.ts";
import { UpstreamError } from "../src/server/upstream.ts";

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

// Just enough of the Cache API for the verdicts.
const memoryCache = () => {
  const store = new Map<string, string>();
  const cache = {
    match: async (request: Request) => {
      const body = store.get(request.url);
      return body === undefined ? undefined : new Response(body);
    },
    put: async (request: Request, response: Response) => {
      store.set(request.url, await response.text());
    },
  } as unknown as Cache;
  return { store, verdicts: { cache, origin: "https://threadshot.app" } satisfies Verdicts };
};

const jsonResponse = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json; charset=utf-8" } });

const account = (acct: string, id = acct) => ({
  id,
  username: acct.split("@")[0],
  acct,
  display_name: `${acct} :blob:`,
  url: `https://mastodon.social/@${acct}`,
  avatar_static: `https://files.mastodon.social/avatars/${id}.png`,
  emojis: [{ shortcode: "blob" }],
});

const status = (id: string, overrides: Record<string, unknown> = {}) => ({
  id,
  created_at: "2026-11-30T12:00:00.000Z",
  in_reply_to_id: null,
  in_reply_to_account_id: null,
  spoiler_text: "",
  content: `<p>post ${id}</p>`,
  replies_count: 2,
  reblogs_count: 3,
  favourites_count: 4,
  account: account("alice", "1"),
  media_attachments: [],
  mentions: [],
  card: null,
  ...overrides,
});

const path = (link: string) => editorTargetFor(new URL(link))?.path ?? null;

test("posts on known servers open the editor", () => {
  assert.equal(path("https://mastodon.social/@Gargron/117705421795665436"), "/generate?mastodon=mastodon.social%2F117705421795665436");
  assert.equal(path("https://hachyderm.io/@a@other.example/123/"), "/generate?mastodon=hachyderm.io%2F123");
  assert.equal(path("https://mastodon.social/users/Gargron/statuses/123"), "/generate?mastodon=mastodon.social%2F123");
  assert.equal(path("https://mastodon.social/@Gargron"), null);
  assert.equal(path("https://mastodon.social/@Gargron/media"), null);
  assert.deepEqual(editorTargetInText("look https://fosstodon.org/@x/42."), {
    platform: "mastodon",
    path: "/generate?mastodon=fosstodon.org%2F42",
  });
});

test("other hosts are only tried when asked", () => {
  assert.equal(path("https://social.example.org/@me/123"), null);
  assert.deepEqual(mastodonTargetInText("https://social.example.org/@me/123"), {
    platform: "mastodon",
    path: "/generate?mastodon=social.example.org%2F123",
  });
  assert.equal(mastodonTargetInText("https://example.org/blog/post-1"), null);
  assert.deepEqual(mastodonStatusFrom(new URL("https://pl.example.org/notice/AbC123")), { host: "pl.example.org", id: "AbC123" });
  assert.deepEqual(mastodonStatusFrom(new URL("https://gts.example.org/@me/statuses/01HABCDEF")), { host: "gts.example.org", id: "01HABCDEF" });
  // Addresses that could reach a private network are never tried.
  for (const link of [
    "https://127.0.0.1/@a/1",
    "https://[::1]/@a/1",
    "https://localhost/@a/1",
    "https://router.local/@a/1",
    "https://db.internal/@a/1",
    "https://social.example.org:8443/@a/1",
    "http://social.example.org/@a/1",
    "https://u:p@social.example.org/@a/1",
    "https://threadshot.app/@a/1",
  ]) {
    assert.equal(mastodonTargetInText(link), null, link);
  }
});

test("the editor's mastodon value is checked again", () => {
  assert.deepEqual(parseMastodonParam("Mastodon.Social/123"), { host: "mastodon.social", id: "123" });
  assert.equal(parseMastodonParam("10.0.0.1/123"), null);
  assert.equal(parseMastodonParam("mastodon.social/1/2"), null);
  assert.equal(parseMastodonParam("mastodon.social"), null);
  assert.equal(parseMastodonParam(null), null);
  assert.equal(isPublicHost("169.254.169.254"), false);
  assert.equal(isPublicHost("metadata.google.internal"), false);
});

test("pasting a link no site claims offers to try it as Mastodon", () => {
  const home = { host: "threadshot.app", pathname: "/", search: "" };
  assert.deepEqual(pasteActionFor("https://social.example.org/@me/123", home), {
    kind: "try-mastodon",
    target: { platform: "mastodon", path: "/generate?mastodon=social.example.org%2F123" },
  });
  assert.equal(pasteActionFor("https://mastodon.social/@me/123", home)?.kind, "open");
  assert.deepEqual(
    pasteActionFor("https://mastodon.social/@me/123", { ...home, pathname: "/generate", search: "?mastodon=mastodon.social%2F123" }),
    { kind: "same" }
  );
  assert.equal(platformName({ platform: "mastodon", path: "" }), "Mastodon post");
});

test("history keeps Mastodon links on the server they were loaded from", () => {
  assert.deepEqual(canonicalSourceUrl("https://social.example.org/@me@other.example/123"), {
    platform: "mastodon",
    url: "https://social.example.org/@me@other.example/123",
  });
  assert.equal(canonicalSourceUrl("https://localhost/@me/123"), null);
  assert.equal(canonicalSourceUrl("https://social.example.org/notice/123"), null);
});

test("Mastodon's link and mention markup becomes plain links", () => {
  const html = mastodonHtml(
    {
      content:
        '<p class="quote-inline">RE: <a href="https://m.s/@a/1">m.s/@a/1</a></p>' +
        '<p><a href="https://example.com/a/long/path"><span class="invisible">https://</span><span class="ellipsis">example.com/a/long</span><span class="invisible">/path</span></a> ' +
        '<span class="h-card"><a href="https://m.s/@bob" class="u-url mention">@<span>bob</span></a></span> ' +
        '<a href="https://m.s/tags/cats" class="mention hashtag">#<span>cats</span></a></p>',
      spoiler_text: "cats & <dogs>",
      poll: { options: [{ title: "yes" }, { title: "no" }] },
    },
    true
  );
  assert.equal(
    html,
    "<p><strong>Content warning: cats &#38; &#60;dogs&#62;</strong></p>" +
      '<p><a href="https://example.com/a/long/path">example.com/a/long…</a> ' +
      '<span class="h-card"><a href="https://m.s/@bob" class="u-url mention">@bob</a></span> ' +
      '<a href="https://m.s/tags/cats" class="mention hashtag">#cats</a></p>' +
      "<ul><li>yes</li><li>no</li></ul>"
  );
});

test("a post comes with the posts above it and its direct replies", async () => {
  const main = status("10", {
    in_reply_to_id: "9",
    in_reply_to_account_id: "2",
    mentions: [{ id: "2", acct: "bob@other.example", url: "https://other.example/@bob" }],
    media_attachments: [
      {
        type: "image",
        url: "https://files.mastodon.social/a.png",
        preview_url: "https://files.mastodon.social/a-small.png",
        description: "A cat",
        meta: { original: { width: 800, height: 600 } },
      },
      {
        type: "video",
        url: "https://cdn.example.net/v.mp4",
        preview_url: "https://cdn.example.net/v.jpg",
        meta: { original: { width: 1280, height: 720, duration: 12.5 } },
      },
      { type: "audio", url: "https://files.mastodon.social/a.mp3" },
      { type: "image", url: "http://insecure.example/a.png" },
    ],
  });
  const context = {
    ancestors: [
      status("7", { account: account("carol@third.example", "3") }),
      status("8", { in_reply_to_id: "7" }),
      status("9", { in_reply_to_id: "8", account: account("bob@other.example", "2") }),
    ],
    descendants: [
      status("11", { in_reply_to_id: "10", account: account("dan", "4") }),
      status("12", { in_reply_to_id: "11" }),
      status("13", { in_reply_to_id: "10" }),
    ],
  };
  const asked: string[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    asked.push(url);
    return jsonResponse(url.endsWith("/context") ? context : main);
  }) as typeof fetch;

  const { verdicts } = memoryCache();
  const thread = await fetchMastodonThread({ host: "mastodon.social", id: "10" }, verdicts);
  // Known servers aren't asked what they are.
  assert.deepEqual(asked.toSorted(), [
    "https://mastodon.social/api/v1/statuses/10",
    "https://mastodon.social/api/v1/statuses/10/context",
  ]);
  assert.equal(thread.sourceUrl, "https://mastodon.social/@alice/10");
  assert.equal(thread.post.author.name, "alice");
  assert.equal(thread.post.author.handle, "alice@mastodon.social");
  assert.equal(thread.post.replyingTo, "bob@other.example");
  assert.equal(thread.post.likes, 4);
  assert.equal(thread.post.reposts, 3);
  assert.deepEqual(thread.post.media, [
    { type: "photo", url: "https://files.mastodon.social/a.png", width: 800, height: 600, alt: "A cat" },
    {
      type: "video",
      url: "https://cdn.example.net/v.jpg",
      video: "https://cdn.example.net/v.mp4",
      width: 1280,
      height: 720,
      duration: 12.5,
      alt: undefined,
    },
  ]);
  assert.equal(thread.post.parent?.id, "9");
  assert.equal(thread.post.parent?.author.handle, "bob@other.example");
  assert.equal(thread.post.parent?.parent?.id, "8");
  assert.equal(thread.post.parent?.parent?.parent?.id, "7");
  assert.deepEqual(thread.replies.map((reply) => reply.id), ["11", "13"]);
  assert.deepEqual(mediaUrlsOf(thread).toSorted(), [
    "https://cdn.example.net/v.jpg",
    "https://files.mastodon.social/a.png",
    "https://files.mastodon.social/avatars/1.png",
    "https://files.mastodon.social/avatars/2.png",
    "https://files.mastodon.social/avatars/3.png",
    "https://files.mastodon.social/avatars/4.png",
  ]);
});

test("another host must show it runs Mastodon before a post is asked for", async () => {
  const asked: string[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    asked.push(url);
    if (url.endsWith("/api/v1/instance")) {
      return new Response("<html>not here</html>", { headers: { "content-type": "text/html" } });
    }
    return jsonResponse(status("1"));
  }) as typeof fetch;

  const { store, verdicts } = memoryCache();
  await assert.rejects(
    fetchMastodonThread({ host: "blog.example.org", id: "1" }, verdicts),
    (error) => error instanceof UpstreamError && error.status === 422
  );
  assert.deepEqual(asked, ["https://blog.example.org/api/v1/instance"]);
  assert.equal(store.get("https://threadshot.app/__mastodon/server/blog.example.org"), "0");
  // The "no" is kept, so the host isn't asked again.
  assert.equal(await isMastodonServer("blog.example.org", verdicts), false);
  assert.equal(asked.length, 1);
});

test("a host that answers like Mastodon is remembered", async () => {
  let calls = 0;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    calls += 1;
    assert.equal(init?.redirect, "manual");
    assert.equal(String(input), "https://social.example.org/api/v1/instance");
    return jsonResponse({ uri: "social.example.org", version: "4.3.0" });
  }) as typeof fetch;
  const { verdicts } = memoryCache();
  assert.equal(await isMastodonServer("social.example.org", verdicts), true);
  assert.equal(await isMastodonServer("social.example.org", verdicts), true);
  assert.equal(calls, 1);
  assert.equal(await isMastodonServer("localhost", verdicts), false);
  assert.equal(calls, 1);
});

test("redirects, sign-in walls and huge answers are refused", async () => {
  const { verdicts } = memoryCache();
  globalThis.fetch = (async () =>
    new Response(null, { status: 302, headers: { location: "http://10.0.0.1/" } })) as typeof fetch;
  await assert.rejects(
    fetchMastodonThread({ host: "mastodon.social", id: "1" }, verdicts),
    (error) => error instanceof UpstreamError && error.status === 502
  );

  globalThis.fetch = (async () => new Response("{}", { status: 401 })) as typeof fetch;
  await assert.rejects(
    fetchMastodonThread({ host: "mastodon.social", id: "1" }, verdicts),
    (error) => error instanceof UpstreamError && error.status === 403
  );

  globalThis.fetch = (async () =>
    new Response("{}", {
      headers: { "content-type": "application/json", "content-length": String(10 * 1024 * 1024) },
    })) as typeof fetch;
  await assert.rejects(
    fetchMastodonThread({ host: "mastodon.social", id: "1" }, verdicts),
    (error) => error instanceof UpstreamError && error.status === 502
  );
});

test("the image proxy allows only exact URLs seen in a loaded thread", async () => {
  const { verdicts } = memoryCache();
  const seen = new URL("https://cdn.example.net/a.png");
  const sameHostOtherPath = new URL("https://cdn.example.net/other.png");
  const videoUrl = new URL("https://cdn.example.net/v.mp4");
  const otherHost = new URL("https://other.example.net/a.png");
  assert.equal(await isMastodonMediaUrl(seen, verdicts), false);
  await rememberMediaUrls(
    {
      post: {
        id: "1",
        author: { name: "a", handle: "a@x.example", avatar: seen.href, isSquare: true, verified: null },
        createdUtc: 0,
        html: "",
        likes: 0,
        replies: 0,
        media: [
          { type: "photo", url: "https://pbs.twimg.com/media/a.jpg", width: 1, height: 1 },
          { type: "video", url: seen.href, video: videoUrl.href, width: 1, height: 1 },
        ],
      },
      replies: [],
      sourceUrl: "https://x.example/@a/1",
    },
    verdicts
  );
  assert.equal(await isMastodonMediaUrl(seen, verdicts), true);
  assert.equal(await isMastodonMediaUrl(sameHostOtherPath, verdicts), false);
  assert.equal(await isMastodonMediaUrl(videoUrl, verdicts), false);
  assert.equal(await isMastodonMediaUrl(otherHost, verdicts), false);
});

test("Mastodon handles are redacted whole", () => {
  const html = applyCensoring("<p>hi @averyveryverylongname@social.example.org and @bob</p>", {
    usernames: false,
    subreddits: false,
    handles: true,
    style: "hide",
  });
  assert.equal(html, "<p>hi  and </p>");
});

test("alt text names Mastodon and the authors' picture descriptions", () => {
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
  const { text, slug } = xAltText(
    {
      id: "1",
      author: { name: "Alice", handle: "alice@mastodon.social", isSquare: true, verified: null },
      createdUtc: 0,
      html: "<p>Hello fediverse</p>",
      likes: 0,
      replies: 0,
      media: [{ type: "photo", url: "https://files.mastodon.social/a.png", width: 1, height: 1, alt: "A cat" }],
    },
    [],
    options,
    "mastodon"
  );
  assert.equal(
    text,
    "Alice (@alice@mastodon.social) posted a photo on Mastodon: “Hello fediverse.” Photo description: A cat.",
  );
  assert.equal(slug, "alice-hello-fediverse");
});

test("isPublicHost rejects ownHost case-insensitively", () => {
  assert.equal(isPublicHost("custom.social", "Custom.Social:8443"), false);
  assert.equal(isPublicHost("sub.custom.social", "custom.social"), false);
  assert.equal(isPublicHost("mastodon.social", "custom.social"), true);
});

test("mediaUrlsOf returns exact media URLs excluding videos, allowed CDNs, and ownHost", () => {
  const urls = mediaUrlsOf(
    {
      post: {
        id: "1",
        author: {
          name: "Alice",
          handle: "alice@social.org",
          avatar: "https://custom.social/avatar.png",
          isSquare: true,
          verified: null,
        },
        createdUtc: 0,
        html: "",
        likes: 0,
        replies: 0,
        media: [
          { type: "photo", url: "https://pbs.twimg.com/media/allowed.jpg", width: 1, height: 1 },
          { type: "photo", url: "https://media.social.org/photo.png", width: 1, height: 1 },
          {
            type: "video",
            url: "https://media.social.org/poster.jpg",
            video: "https://media.social.org/clip.mp4",
            width: 1,
            height: 1,
          },
        ],
      },
      replies: [],
      sourceUrl: "https://social.org/@alice/1",
    },
    "custom.social"
  );
  assert.deepEqual(urls, [
    "https://media.social.org/photo.png",
    "https://media.social.org/poster.jpg",
  ]);
});

test("alphanumeric Fediverse status IDs round-trip with /@user/statuses/id", () => {
  const built = threadOf(
    {
      id: "AbCdEf123",
      created_at: "2026-11-30T10:00:00.000Z",
      content: "<p>hello</p>",
      account: { acct: "alice", display_name: "Alice", username: "alice", avatar: "" },
    },
    null,
    "pleroma.org"
  );
  assert.equal(built.sourceUrl, "https://pleroma.org/@alice/statuses/AbCdEf123");
  assert.deepEqual(mastodonStatusFrom(new URL(built.sourceUrl)), {
    host: "pleroma.org",
    id: "AbCdEf123",
  });
  assert.deepEqual(
    mastodonStatusFrom(new URL("https://pleroma.org/@alice@remote.org/statuses/AbCdEf123")),
    { host: "pleroma.org", id: "AbCdEf123" }
  );
  assert.deepEqual(canonicalSourceUrl(built.sourceUrl), {
    platform: "mastodon",
    url: "https://pleroma.org/@alice/statuses/AbCdEf123",
  });
  assert.deepEqual(canonicalSourceUrl("https://pleroma.org/@alice@remote.org/statuses/AbCdEf123/"), {
    platform: "mastodon",
    url: "https://pleroma.org/@alice@remote.org/statuses/AbCdEf123",
  });
});

test("mediaUrlsOf caps at MAX_MEDIA_URLS (40) and prioritizes main and quoted media over ancestors and replies", async () => {
  assert.equal(MAX_MEDIA_URLS, 40);

  const quoted = status("99", {
    account: account("quoted", "quoted"),
    media_attachments: [
      {
        type: "image",
        url: "https://cdn.example.net/quoted-photo.png",
        meta: { original: { width: 100, height: 100 } },
      },
    ],
  });
  const main = status("10", {
    in_reply_to_id: "9",
    account: account("root", "root"),
    media_attachments: [
      {
        type: "image",
        url: "https://cdn.example.net/root-photo.png",
        meta: { original: { width: 100, height: 100 } },
      },
    ],
    quote: { state: "accepted", quoted_status: quoted },
  });
  const ancestors = [
    status("8", {
      account: account("grandparent", "gp"),
      media_attachments: [
        {
          type: "image",
          url: "https://cdn.example.net/gp-photo.png",
          meta: { original: { width: 100, height: 100 } },
        },
      ],
    }),
    status("9", {
      in_reply_to_id: "8",
      account: account("parent", "parent"),
      media_attachments: [
        {
          type: "image",
          url: "https://cdn.example.net/parent-photo.png",
          meta: { original: { width: 100, height: 100 } },
        },
      ],
    }),
  ];
  const descendants = Array.from({ length: 40 }, (_, index) =>
    status(String(100 + index), {
      in_reply_to_id: "10",
      account: account(`user${index}`, `u${index}`),
      media_attachments: [
        {
          type: "image",
          url: `https://cdn.example.net/reply-${index}.png`,
          meta: { original: { width: 100, height: 100 } },
        },
      ],
    })
  );

  const built = threadOf(main, { ancestors, descendants }, "social.example.org");
  const urls = mediaUrlsOf(built);

  // Total unique URLs in the thread is 88, capped at MAX_MEDIA_URLS (40).
  assert.equal(urls.length, MAX_MEDIA_URLS);

  // Exact priority order: main post -> quoted post -> ancestors (nearest first) -> replies.
  assert.deepEqual(urls.slice(0, 8), [
    "https://files.mastodon.social/avatars/root.png",
    "https://cdn.example.net/root-photo.png",
    "https://files.mastodon.social/avatars/quoted.png",
    "https://cdn.example.net/quoted-photo.png",
    "https://files.mastodon.social/avatars/parent.png",
    "https://cdn.example.net/parent-photo.png",
    "https://files.mastodon.social/avatars/gp.png",
    "https://cdn.example.net/gp-photo.png",
  ]);
  // Remaining 32 slots hold the first 16 replies (avatar + photo each); later replies are omitted.
  assert.equal(urls[8], "https://files.mastodon.social/avatars/u0.png");
  assert.equal(urls[9], "https://cdn.example.net/reply-0.png");
  assert.equal(urls[39], "https://cdn.example.net/reply-15.png");
  assert.equal(urls.includes("https://cdn.example.net/reply-16.png"), false);
  assert.equal(urls.includes("https://cdn.example.net/reply-39.png"), false);

  // rememberMediaUrls issues at most MAX_MEDIA_URLS cache puts, keeping main and quoted media allowed.
  const { store, verdicts } = memoryCache();
  await rememberMediaUrls(built, verdicts);
  assert.equal(store.size, MAX_MEDIA_URLS);
  assert.equal(await isMastodonMediaUrl(new URL("https://cdn.example.net/root-photo.png"), verdicts), true);
  assert.equal(await isMastodonMediaUrl(new URL("https://cdn.example.net/quoted-photo.png"), verdicts), true);
  assert.equal(await isMastodonMediaUrl(new URL("https://cdn.example.net/reply-39.png"), verdicts), false);
});

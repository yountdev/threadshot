import assert from "node:assert/strict";
import { afterEach, test } from "node:test";

import { xAltText, type AltOptions } from "../src/lib/altText.ts";
import { editorTargetFor, editorTargetInText, mastodonTargetInText } from "../src/lib/links.ts";
import { isPublicHost, mastodonStatusFrom, parseMastodonParam } from "../src/lib/mastodon.ts";
import { pasteActionFor, platformName } from "../src/lib/pasteAnywhere.ts";
import { applyCensoring } from "../src/lib/censorText.ts";
import { canonicalSourceUrl } from "../src/server/historyCore.ts";
import { verifySignedMediaParams } from "../src/server/img.ts";
import {
  fetchMastodonThread,
  isMastodonServer,
  mastodonHtml,
  mediaUrlsOf,
  signMastodonMedia,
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
    "https://cdn.example.net/v.mp4",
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

test("signMastodonMedia signs avatars, cards, photos, and videos with stateless HMAC tokens", async () => {
  const key = "mastodon-media-signing-key";
  const now = 1_800_000_000;
  const thread = {
    post: {
      id: "1",
      author: {
        name: "a",
        handle: "a@x.example",
        avatar: "https://cdn.social.net/avatar.png",
        isSquare: true,
        verified: null,
      },
      createdUtc: 0,
      html: "",
      likes: 0,
      replies: 0,
      card: { title: "Card", domain: "social.net", image: "https://cdn.social.net/card.jpg" },
      media: [
        { type: "photo" as const, url: "https://pbs.twimg.com/media/a.jpg", width: 1, height: 1 },
        {
          type: "video" as const,
          url: "https://cdn.social.net/poster.jpg",
          video: "https://cdn.social.net/clip.mp4",
          width: 1,
          height: 1,
        },
      ],
    },
    replies: [],
    sourceUrl: "https://x.example/@a/1",
  };

  const signed = await signMastodonMedia(thread, { key, ownHost: "threadshot.app", nowSeconds: now });
  assert.ok(signed.post.author.avatar?.startsWith("/api/img?"));
  assert.ok(signed.post.card?.image?.startsWith("/api/img?"));
  // Already-allowlisted CDN stays raw so proxiedImageSrc handles it normally.
  assert.equal(signed.post.media[0]?.url, "https://pbs.twimg.com/media/a.jpg");
  assert.ok(signed.post.media[1]?.url.startsWith("/api/img?"));
  assert.ok(signed.post.media[1]?.video?.startsWith("/api/img?"));

  const verifiedAvatar = await verifySignedMediaParams(
    new URL(signed.post.author.avatar!, "https://threadshot.app").searchParams,
    { key, ownHost: "threadshot.app", nowSeconds: now }
  );
  assert.equal(verifiedAvatar?.target.href, "https://cdn.social.net/avatar.png");
  assert.equal(verifiedAvatar?.kind, "image");

  const verifiedCard = await verifySignedMediaParams(
    new URL(signed.post.card!.image!, "https://threadshot.app").searchParams,
    { key, ownHost: "threadshot.app", nowSeconds: now }
  );
  assert.equal(verifiedCard?.target.href, "https://cdn.social.net/card.jpg");
  assert.equal(verifiedCard?.kind, "image");

  const verifiedVideo = await verifySignedMediaParams(
    new URL(signed.post.media[1]!.video!, "https://threadshot.app").searchParams,
    { key, ownHost: "threadshot.app", nowSeconds: now }
  );
  assert.equal(verifiedVideo?.target.href, "https://cdn.social.net/clip.mp4");
  assert.equal(verifiedVideo?.kind, "video");

  // Without a signing key, URLs are not signed.
  const unsigned = await signMastodonMedia(thread, { key: "", ownHost: "threadshot.app", nowSeconds: now });
  assert.equal(unsigned.post.author.avatar, "https://cdn.social.net/avatar.png");
  assert.equal(unsigned.post.media[1]?.video, "https://cdn.social.net/clip.mp4");
});

test("signMastodonMedia enforces the 40-URL cap across concurrent replies and deduplicates shared URLs", async () => {
  const key = "mastodon-media-signing-key";
  const now = 1_800_000_000;
  const sharedAvatar = "https://cdn.social.net/avatars/shared.png";
  const sharedPhoto = "https://cdn.social.net/media/shared-photo.jpg";

  // 50 concurrent replies: each has a unique avatar (except duplicates of sharedAvatar),
  // plus unique photos, totaling well over 40 distinct URLs.
  const replies = Array.from({ length: 50 }, (_, index) => ({
    id: `reply-${index}`,
    author: {
      name: `user-${index}`,
      handle: `user${index}@social.example`,
      avatar: index % 10 === 0 ? sharedAvatar : `https://cdn.social.net/avatars/u-${index}.png`,
      isSquare: true,
      verified: null,
    },
    createdUtc: now + index,
    html: "",
    likes: 0,
    replies: 0,
    media: [
      {
        type: "photo" as const,
        url: index === 0 || index === 49 ? sharedPhoto : `https://cdn.social.net/media/p-${index}.jpg`,
        width: 1,
        height: 1,
      },
    ],
  }));

  const thread = {
    post: {
      id: "main",
      author: {
        name: "main",
        handle: "main@social.example",
        avatar: sharedAvatar,
        isSquare: true,
        verified: null,
      },
      createdUtc: now,
      html: "",
      likes: 0,
      replies: 50,
      media: [{ type: "photo" as const, url: sharedPhoto, width: 1, height: 1 }],
    },
    replies,
    sourceUrl: "https://social.example/@main/1",
  };

  const signed = await signMastodonMedia(thread, { key, ownHost: "threadshot.app", nowSeconds: now });

  const signedUrls = new Set<string>();
  const unsignedUrls = new Set<string>();
  const collect = (value: string | undefined) => {
    if (!value) {
      return;
    }
    if (value.startsWith("/api/img?")) {
      signedUrls.add(value);
    } else {
      unsignedUrls.add(value);
    }
  };

  collect(signed.post.author.avatar);
  signed.post.media.forEach((item) => collect(item.url));
  for (const reply of signed.replies) {
    collect(reply.author.avatar);
    reply.media.forEach((item) => collect(item.url));
  }

  // Strictly capped at 40 unique signed URLs despite concurrent Promise.all waves.
  assert.equal(signedUrls.size, 40);
  assert.ok(unsignedUrls.size > 0);

  // Duplicate URLs share the exact same signed URL even in replies past the 40-URL cap.
  assert.ok(signed.post.author.avatar?.startsWith("/api/img?"));
  assert.equal(signed.replies[0]?.author.avatar, signed.post.author.avatar);
  assert.equal(signed.replies[40]?.author.avatar, signed.post.author.avatar);
  assert.ok(signed.post.media[0]?.url.startsWith("/api/img?"));
  assert.equal(signed.replies[0]?.media[0]?.url, signed.post.media[0]?.url);
  assert.equal(signed.replies[49]?.media[0]?.url, signed.post.media[0]?.url);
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

test("mediaUrlsOf returns exact media URLs including videos, excluding allowed CDNs and ownHost", () => {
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
    "https://media.social.org/clip.mp4",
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

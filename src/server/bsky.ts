import { escapeHtml } from "../lib/escapeHtml.ts";
import { BSKY_ACTOR, BSKY_RKEY } from "../lib/links.ts";
import type { BskyThread } from "../types/bsky";
import type { XAuthor, XLinkCard, XMedia, XPost } from "../types/x";
import { JSON_HEADERS, readUpstreamJson, UpstreamError } from "./upstream.ts";

// Bluesky's public AppView answers without an account. One request reads the
// post, the posts above it and its replies.
const API_URL = "https://public.api.bsky.app/xrpc/app.bsky.feed.getPostThread";
const TIMEOUT_MS = 5000;
const PARENT_HEIGHT = 3;
const MAX_BSKY_JSON_BYTES = 4 * 1024 * 1024;
const MAX_BSKY_ERROR_BYTES = 64 * 1024;
export const MAX_REPLIES = 100;

export { BSKY_ACTOR, BSKY_RKEY };

export const parseBskyParams = (params: URLSearchParams) => {
  const actor = params.get("actor") ?? "";
  const rkey = params.get("rkey") ?? "";
  return BSKY_ACTOR.test(actor) && BSKY_RKEY.test(rkey)
    ? { actor: actor.toLowerCase(), rkey }
    : null;
};

// Accounts that asked to be hidden from people who aren't signed in.
const LOGGED_OUT_HIDDEN = "!no-unauthenticated";

const NOT_FOUND = "That Bluesky post doesn't exist or was deleted.";
const NO_ANSWER = "Bluesky did not answer. Try again in a moment.";
const SIGNED_IN_ONLY = "That account only shows its posts to people signed in to Bluesky.";
const BLOCKED = "That Bluesky post is blocked and can't be loaded.";

interface Label {
  val?: string;
}

interface ProfileView {
  did: string;
  handle: string;
  displayName?: string;
  avatar?: string;
  labels?: Label[];
  associated?: { labeler?: boolean };
  verification?: { verifiedStatus?: string; trustedVerifierStatus?: string };
}

interface Facet {
  index?: { byteStart?: number; byteEnd?: number };
  features?: { $type?: string }[];
}

interface PostRecord {
  text?: string;
  facets?: Facet[];
  createdAt?: string;
}

interface ImageView {
  thumb?: string;
  fullsize?: string;
  alt?: string;
  aspectRatio?: { width?: number; height?: number };
}

interface ViewRecord {
  $type?: string;
  uri?: string;
  author?: ProfileView;
  creator?: ProfileView;
  displayName?: string;
  name?: string;
  record?: { name?: string };
  value?: PostRecord;
  embeds?: EmbedView[];
  indexedAt?: string;
  likeCount?: number;
  replyCount?: number;
  repostCount?: number;
}

interface EmbedView {
  $type?: string;
  images?: ImageView[];
  thumbnail?: string;
  alt?: string;
  aspectRatio?: { width?: number; height?: number };
  external?: { uri?: string; title?: string; thumb?: string };
  record?: ViewRecord & { record?: ViewRecord };
  media?: EmbedView;
}

export interface PostView {
  uri: string;
  author: ProfileView;
  record?: PostRecord;
  embed?: EmbedView;
  indexedAt?: string;
  likeCount?: number;
  replyCount?: number;
  repostCount?: number;
}

export interface ThreadNode {
  $type?: string;
  post?: PostView;
  parent?: ThreadNode;
  replies?: ThreadNode[];
  notFound?: boolean;
  blocked?: boolean;
}

interface ThreadResponse {
  thread?: ThreadNode;
  threadgate?: { record?: { hiddenReplies?: string[] } };
}

const isHidden = (author: ProfileView | undefined) =>
  !author || Boolean(author.labels?.some((label) => label.val === LOGGED_OUT_HIDDEN));

const LINK_FEATURES = new Set([
  "app.bsky.richtext.facet#link",
  "app.bsky.richtext.facet#mention",
  "app.bsky.richtext.facet#tag",
]);

const isUtf8Boundary = (bytes: Uint8Array, index: number) =>
  index === bytes.length || (bytes[index] & 0xc0) !== 0x80;

// Facets count UTF-8 bytes. Links, mentions and tags are drawn as links.
export const bskyHtml = (
  text: string | undefined,
  facets: Facet[] | null | undefined = []
): string => {
  if (!text || !text.trim()) {
    return "";
  }
  const bytes = new TextEncoder().encode(text);
  const decoder = new TextDecoder();
  const list = Array.isArray(facets) ? facets : [];
  const spans = list
    .flatMap((facet) => {
      const start = facet?.index?.byteStart;
      const end = facet?.index?.byteEnd;
      const isLink =
        Array.isArray(facet?.features) &&
        facet.features.some((feature) => LINK_FEATURES.has(feature?.$type ?? ""));
      return isLink &&
        Number.isInteger(start) &&
        Number.isInteger(end) &&
        (start as number) >= 0 &&
        (end as number) > (start as number) &&
        (end as number) <= bytes.length &&
        isUtf8Boundary(bytes, start as number) &&
        isUtf8Boundary(bytes, end as number)
        ? [{ start: start as number, end: end as number }]
        : [];
    })
    .sort((a, b) => a.start - b.start);

  const paragraphs: string[] = [];
  let current = "";
  const append = (chunk: string, isLink: boolean) => {
    const parts = chunk.split(/\n{2,}/);
    for (let index = 0; index < parts.length; index += 1) {
      if (index > 0) {
        paragraphs.push(current);
        current = "";
      }
      const escaped = escapeHtml(parts[index]);
      if (escaped) {
        current += isLink ? `<a>${escaped}</a>` : escaped;
      }
    }
  };

  let at = 0;
  for (const span of spans) {
    if (span.start < at) {
      continue;
    }
    append(decoder.decode(bytes.subarray(at, span.start)), false);
    append(decoder.decode(bytes.subarray(span.start, span.end)), true);
    at = span.end;
  }
  append(decoder.decode(bytes.subarray(at)), false);
  paragraphs.push(current);

  const nonEmpty = paragraphs.filter((paragraph) => paragraph.trim().length > 0);
  if (!nonEmpty.length) {
    return "";
  }
  nonEmpty[0] = nonEmpty[0].trimStart();
  nonEmpty[nonEmpty.length - 1] = nonEmpty[nonEmpty.length - 1].trimEnd();
  return nonEmpty.map((paragraph) => `<p>${paragraph.replace(/\n/g, "<br>")}</p>`).join("");
};

const httpsUrl = (url: string | undefined) => (url?.startsWith("https://") ? url : undefined);

const authorOf = (profile: ProfileView): XAuthor => ({
  name: profile.displayName?.trim() || profile.handle,
  handle: profile.handle,
  avatar: httpsUrl(profile.avatar),
  isSquare: Boolean(profile.associated?.labeler),
  verified:
    profile.verification?.verifiedStatus === "valid" ||
    profile.verification?.trustedVerifierStatus === "valid"
      ? "blue"
      : null,
});

const timeOf = (record: PostRecord | undefined, indexedAt: string | undefined) => {
  const created = Date.parse(record?.createdAt ?? "");
  const indexed = Date.parse(indexedAt ?? "");
  // A client can write any date, so a post from the future takes the time
  // Bluesky saw it.
  const time = Number.isFinite(created) && !(created > indexed) ? created : indexed;
  return Number.isFinite(time) ? Math.floor(time / 1000) : 0;
};

const rkeyOf = (uri: string | undefined) => uri?.split("/").at(-1) ?? "";

const sizeOf = (aspect: EmbedView["aspectRatio"]) =>
  aspect?.width && aspect.height && aspect.width > 0 && aspect.height > 0
    ? { width: aspect.width, height: aspect.height }
    : { width: 1, height: 1 };

const positiveDimension = (value: string | null): number | undefined => {
  if (!value) {
    return undefined;
  }
  const num = Number(value);
  return Number.isFinite(num) && num > 0 ? num : undefined;
};

const tenorUrl = (uri: string | undefined): URL | undefined => {
  if (!uri) {
    return undefined;
  }
  let parsed: URL;
  try {
    parsed = new URL(uri);
  } catch {
    return undefined;
  }
  return parsed.protocol === "https:" &&
    parsed.hostname === "media.tenor.com" &&
    !parsed.port &&
    !parsed.username &&
    !parsed.password
    ? parsed
    : undefined;
};

const mediaOf = (embed: EmbedView | undefined): XMedia[] => {
  if (!embed) {
    return [];
  }
  if (embed.$type === "app.bsky.embed.images#view") {
    return (embed.images ?? []).flatMap((image) => {
      const url = httpsUrl(image.fullsize) ?? httpsUrl(image.thumb);
      return url
        ? [{ type: "photo" as const, url, ...sizeOf(image.aspectRatio), alt: image.alt?.trim() || undefined }]
        : [];
    });
  }
  // Bluesky streams video as HLS, which can't be read for a frame, so a
  // video shows its thumbnail.
  if (embed.$type === "app.bsky.embed.video#view") {
    const url = httpsUrl(embed.thumbnail);
    return url
      ? [{ type: "video", url, ...sizeOf(embed.aspectRatio), alt: embed.alt?.trim() || undefined }]
      : [];
  }
  // Bluesky attaches Tenor GIFs as external embeds on media.tenor.com with
  // ww/hh query dimensions.
  if (embed.$type === "app.bsky.embed.external#view") {
    const tenor = tenorUrl(embed.external?.uri);
    if (!tenor) {
      return [];
    }
    const fallbackUrl = /\.mp4$/i.test(tenor.pathname) ? undefined : httpsUrl(embed.external?.uri);
    const url = httpsUrl(embed.external?.thumb) ?? fallbackUrl;
    if (!url) {
      return [];
    }
    const dimensions = sizeOf({
      width: positiveDimension(tenor.searchParams.get("ww")),
      height: positiveDimension(tenor.searchParams.get("hh")),
    });
    return [
      {
        type: "gif",
        url,
        ...dimensions,
        alt: embed.external?.title?.trim() || undefined,
      },
    ];
  }
  return [];
};

const cardOf = (embed: EmbedView | undefined): XLinkCard | undefined => {
  const external = embed?.$type === "app.bsky.embed.external#view" ? embed.external : undefined;
  if (!external?.uri) {
    return undefined;
  }
  let domain: string;
  try {
    domain = new URL(external.uri).hostname.replace(/^www\./, "");
  } catch {
    return undefined;
  }
  return {
    title: external.title?.trim() || domain,
    domain,
    image: httpsUrl(external.thumb),
  };
};

// Non-post record embeds (Starter Packs, Feeds, Lists, Labelers) render as
// text-only link cards without 1.91:1 avatar cropping.
const recordCardOf = (view: ViewRecord | undefined): XLinkCard | undefined => {
  if (!view?.creator || isHidden(view.creator)) {
    return undefined;
  }
  const creator = `@${view.creator.handle}`;
  switch (view.$type) {
    case "app.bsky.graph.defs#starterPackViewBasic":
      return {
        title: view.record?.name?.trim() || "Starter pack",
        domain: `Starter pack by ${creator}`,
      };
    case "app.bsky.feed.defs#generatorView":
      return {
        title: view.displayName?.trim() || "Custom feed",
        domain: `Feed by ${creator}`,
      };
    case "app.bsky.graph.defs#listView":
      return {
        title: view.name?.trim() || "List",
        domain: `List by ${creator}`,
      };
    case "app.bsky.labeler.defs#labelerView":
      return {
        title: view.creator.displayName?.trim() || view.creator.handle,
        domain: `Labeler by ${creator}`,
      };
    default:
      return undefined;
  }
};

// What a post shows besides its text. A quote with media keeps both.
const attachmentsOf = (embed: EmbedView | undefined) => {
  const media = embed?.$type === "app.bsky.embed.recordWithMedia#view" ? embed.media : embed;
  const quote =
    embed?.$type === "app.bsky.embed.record#view"
      ? embed.record
      : embed?.$type === "app.bsky.embed.recordWithMedia#view"
        ? embed.record?.record
        : undefined;
  return { media: mediaOf(media), card: cardOf(media) ?? recordCardOf(quote), quote };
};

// A quoted post shows its own pictures, but not what it quotes.
const quotedOf = (view: ViewRecord | undefined): XPost | undefined => {
  if (view?.$type !== "app.bsky.embed.record#viewRecord" || !view.author || isHidden(view.author)) {
    return undefined;
  }
  const embed = view.embeds?.[0];
  const content = embed?.$type === "app.bsky.embed.recordWithMedia#view" ? embed.media : embed;
  const media = mediaOf(content);
  return {
    id: rkeyOf(view.uri),
    author: authorOf(view.author),
    createdUtc: timeOf(view.value, view.indexedAt),
    html: bskyHtml(view.value?.text, view.value?.facets),
    likes: view.likeCount ?? 0,
    replies: view.replyCount ?? 0,
    reposts: view.repostCount ?? 0,
    media,
    card: media.length ? undefined : cardOf(content),
  };
};

export const postOf = (view: PostView): XPost => {
  const { media, card, quote } = attachmentsOf(view.embed);
  return {
    id: rkeyOf(view.uri),
    author: authorOf(view.author),
    createdUtc: timeOf(view.record, view.indexedAt),
    html: bskyHtml(view.record?.text, view.record?.facets),
    likes: view.likeCount ?? 0,
    replies: view.replyCount ?? 0,
    reposts: view.repostCount ?? 0,
    media,
    card: media.length ? undefined : card,
    quoted: quotedOf(quote),
  };
};

const isPostNode = (node: ThreadNode | undefined): node is ThreadNode & { post: PostView } =>
  node?.$type === "app.bsky.feed.defs#threadViewPost" && Boolean(node.post?.author);

// The posts above, nearest first, until one is missing or hidden.
const withParents = (post: XPost, node: ThreadNode | undefined, height = PARENT_HEIGHT): XPost => {
  if (height <= 0 || !isPostNode(node) || isHidden(node.post.author)) {
    return post;
  }
  return { ...post, parent: withParents(postOf(node.post), node.parent, height - 1) };
};

export const threadOf = (response: ThreadResponse): BskyThread => {
  const root = response.thread;
  if (root?.$type === "app.bsky.feed.defs#blockedPost" || root?.blocked) {
    throw new UpstreamError(403, BLOCKED);
  }
  if (!isPostNode(root)) {
    throw new UpstreamError(404, NOT_FOUND);
  }
  if (isHidden(root.post.author)) {
    throw new UpstreamError(403, SIGNED_IN_ONLY);
  }
  const post = withParents(postOf(root.post), root.parent);
  if (isPostNode(root.parent) && !isHidden(root.parent.post.author)) {
    post.replyingTo = root.parent.post.author.handle;
  }
  // Replies the author hid stay hidden, as on Bluesky.
  const hidden = new Set(response.threadgate?.record?.hiddenReplies ?? []);
  const replies = (root.replies ?? [])
    .filter(isPostNode)
    .filter((node) => !hidden.has(node.post.uri) && !isHidden(node.post.author))
    .slice(0, MAX_REPLIES)
    .map((node) => postOf(node.post));
  return { post, replies };
};

export const fetchBskyThread = async (actor: string, rkey: string): Promise<BskyThread> => {
  const params = new URLSearchParams({
    uri: `at://${actor}/app.bsky.feed.post/${rkey}`,
    depth: "1",
    parentHeight: String(PARENT_HEIGHT),
  });
  let res: Response;
  try {
    res = await fetch(`${API_URL}?${params}`, {
      headers: JSON_HEADERS,
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch {
    throw new UpstreamError(502, NO_ANSWER);
  }
  if (res.status === 400) {
    const body = await readUpstreamJson<{ error?: string }>(res, {
      maxBytes: MAX_BSKY_ERROR_BYTES,
      message: NO_ANSWER,
    }).catch(() => null);
    if (body?.error === "NotFound" || body?.error === "InvalidRequest") {
      throw new UpstreamError(404, NOT_FOUND);
    }
    throw new UpstreamError(502, NO_ANSWER);
  }
  if (!res.ok) {
    await res.body?.cancel().catch(() => {});
    throw new UpstreamError(502, NO_ANSWER);
  }
  return threadOf(
    await readUpstreamJson<ThreadResponse>(res, {
      maxBytes: MAX_BSKY_JSON_BYTES,
      message: NO_ANSWER,
    })
  );
};

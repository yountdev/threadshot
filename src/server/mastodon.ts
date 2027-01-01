import {
  isKnownMastodonHost,
  isPublicHost,
  mastodonStatusFrom,
  type MastodonRef,
} from "../lib/mastodon.ts";
import type { MastodonThread } from "../types/mastodon";
import type { XLinkCard, XMedia, XPost } from "../types/x";
import {
  ALLOWED_IMAGE_HOST,
  ALLOWED_VIDEO_HOST,
  httpsTarget,
  type MediaKind,
  readLimitedBody,
  REDDIT_VIDEO_PROXY_HOST,
  signMediaUrl,
} from "./img.ts";
import { JSON_HEADERS, UpstreamError } from "./upstream.ts";

// Posts are read from the server's public API: the post, then its context
// (the posts above it and the replies under it). A server that isn't on the
// known list is first asked what it is, and that answer is kept for a while.
const TIMEOUT_MS = 5000;
const MAX_INSTANCE_BYTES = 256 * 1024;
const MAX_STATUS_BYTES = 512 * 1024;
const MAX_CONTEXT_BYTES = 4 * 1024 * 1024;
// The card shows up to three posts above the main one and 20 replies.
const MAX_ANCESTORS = 3;
export const MAX_REPLIES = 40;
const MAX_MEDIA_PER_POST = 4;
// Exact media URLs the image proxy may load, per thread. Kept at 40 (matching
// MAX_FIREBASE_ITEMS) so cache writes stay within Workers Free's 50-subrequest
// budget, leaving room for instance probes, upstream fetches, and edge caching.
export const MAX_MEDIA_URLS = 40;

const IS_SERVER_SECONDS = 86_400;
const NOT_SERVER_SECONDS = 3600;
const UNREACHABLE_SECONDS = 600;

const NO_ANSWER = "That server did not answer. Try again in a moment.";
const NOT_FOUND = "That post doesn't exist, was deleted or isn't public.";
const NOT_MASTODON = "That link isn't on a Mastodon server.";

// Redirects are refused, so a server can't send the Worker somewhere else.
// Bodies are read only up to `maxBytes`.
const getJson = async (url: string, maxBytes: number): Promise<unknown> => {
  let res: Response;
  try {
    res = await fetch(url, {
      headers: JSON_HEADERS,
      redirect: "manual",
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch {
    throw new UpstreamError(502, NO_ANSWER);
  }
  if (res.status === 404 || res.status === 410) {
    return null;
  }
  if (res.status === 401 || res.status === 403) {
    throw new UpstreamError(403, "That server only shows this post to people signed in to it.");
  }
  if (!res.ok || !/\bjson\b/i.test(res.headers.get("content-type") ?? "")) {
    throw new UpstreamError(502, NO_ANSWER);
  }
  const bytes = await readLimitedBody(res, maxBytes).catch(() => null);
  if (!bytes) {
    throw new UpstreamError(502, "That post is too big to load.");
  }
  try {
    return JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    throw new UpstreamError(502, NO_ANSWER);
  }
};

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

// Mastodon, Pleroma, Akkoma and GoToSocial all describe themselves here.
const looksLikeInstance = (value: unknown) =>
  isObject(value) &&
  typeof value.version === "string" &&
  (typeof value.uri === "string" || typeof value.domain === "string");

export interface Verdicts {
  cache: Cache | null;
  // This site's origin: the cache only keeps keys on its own zone.
  origin: string;
}

const ownHostOf = (origin: string) => {
  try {
    return new URL(origin).hostname;
  } catch {
    return undefined;
  }
};

const verdictKey = (origin: string, kind: "server", value: string) =>
  new Request(`${origin}/__mastodon/${kind}/${encodeURIComponent(value)}`);

const readVerdict = async (verdicts: Verdicts, kind: "server", value: string) => {
  if (!verdicts.cache) {
    return null;
  }
  const hit = await verdicts.cache
    .match(verdictKey(verdicts.origin, kind, value))
    .catch(() => undefined);
  return hit ? (await hit.text()) === "1" : null;
};

const writeVerdict = async (
  verdicts: Verdicts,
  kind: "server",
  value: string,
  allowed: boolean,
  seconds: number
) => {
  if (!verdicts.cache) {
    return;
  }
  await verdicts.cache
    .put(
      verdictKey(verdicts.origin, kind, value),
      new Response(allowed ? "1" : "0", {
        headers: { "Cache-Control": `public, max-age=${seconds}` },
      })
    )
    .catch(() => undefined);
};

type InstanceProbe = "instance" | "try-v2" | "not-instance" | "transient";

const probeInstance = async (url: string): Promise<InstanceProbe> => {
  let res: Response;
  try {
    res = await fetch(url, {
      headers: JSON_HEADERS,
      redirect: "manual",
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch {
    return "transient";
  }
  if (res.status >= 500 || res.status === 429) {
    return "transient";
  }
  if (res.status === 404 || res.status === 410) {
    return "try-v2";
  }
  if (!res.ok || !/\bjson\b/i.test(res.headers.get("content-type") ?? "")) {
    return "not-instance";
  }
  const bytes = await readLimitedBody(res, MAX_INSTANCE_BYTES).catch(() => null);
  if (!bytes) {
    return "not-instance";
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    return "not-instance";
  }
  return looksLikeInstance(parsed) ? "instance" : "try-v2";
};

// Whether `host` runs Mastodon or a server with the same API. Only public
// DNS names are asked; the answer is kept a day, a definitive "no" an hour.
// Transient upstream outages throw 502 without caching a negative verdict.
export const isMastodonServer = async (host: string, verdicts: Verdicts): Promise<boolean> => {
  if (!isPublicHost(host, ownHostOf(verdicts.origin))) {
    return false;
  }
  if (isKnownMastodonHost(host)) {
    return true;
  }
  const known = await readVerdict(verdicts, "server", host);
  if (known !== null) {
    return known;
  }
  const v1 = await probeInstance(`https://${host}/api/v1/instance`);
  if (v1 === "instance") {
    await writeVerdict(verdicts, "server", host, true, IS_SERVER_SECONDS);
    return true;
  }
  if (v1 === "not-instance") {
    await writeVerdict(verdicts, "server", host, false, NOT_SERVER_SECONDS);
    return false;
  }
  const v2 = await probeInstance(`https://${host}/api/v2/instance`);
  if (v2 === "instance") {
    await writeVerdict(verdicts, "server", host, true, IS_SERVER_SECONDS);
    return true;
  }
  if (v2 === "transient" || (v1 === "transient" && v2 === "try-v2")) {
    throw new UpstreamError(502, NO_ANSWER);
  }
  await writeVerdict(verdicts, "server", host, false, NOT_SERVER_SECONDS);
  return false;
};

interface RawAccount {
  id?: string;
  username?: string;
  acct?: string;
  display_name?: string;
  url?: string;
  avatar_static?: string;
  avatar?: string;
  emojis?: { shortcode?: string }[];
}

interface RawMediaSize {
  width?: number;
  height?: number;
  duration?: number;
}

interface RawMedia {
  type?: string;
  url?: string | null;
  preview_url?: string | null;
  remote_url?: string | null;
  preview_remote_url?: string | null;
  description?: string | null;
  meta?: { original?: RawMediaSize; small?: RawMediaSize } | null;
}

interface RawStatus {
  id?: string;
  url?: string | null;
  created_at?: string;
  in_reply_to_id?: string | null;
  in_reply_to_account_id?: string | null;
  spoiler_text?: string;
  content?: string;
  replies_count?: number;
  reblogs_count?: number;
  favourites_count?: number;
  account?: RawAccount;
  emojis?: { shortcode?: string }[];
  media_attachments?: RawMedia[];
  mentions?: { id?: string; acct?: string; url?: string }[];
  card?: { url?: string; title?: string; image?: string | null } | null;
  poll?: { options?: { title?: string }[] } | null;
  reblog?: RawStatus | null;
  quote?:
    | RawStatus
    | { state?: string; quoted_status?: RawStatus | null; status?: RawStatus | null }
    | null;
  quoted_status?: RawStatus | null;
  pleroma?: { quote?: RawStatus | null } | null;
}

interface RawContext {
  ancestors?: RawStatus[];
  descendants?: RawStatus[];
}

const https = (value: unknown): string | undefined =>
  typeof value === "string" && value.startsWith("https://") && value.length <= 2048
    ? value
    : undefined;

const hostOf = (value: string | undefined) => {
  try {
    return value ? new URL(value).hostname : undefined;
  } catch {
    return undefined;
  }
};

const count = (value: unknown) =>
  typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : 0;

const escapeHtml = (text: string) =>
  text.replace(/[&<>"]/g, (char) => `&#${char.charCodeAt(0)};`);

const hasClass = (attrs: string, token: string): boolean => {
  const match = /\bclass\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(attrs);
  const value = match?.[1] ?? match?.[2];
  return value ? value.split(/\s+/).includes(token) : false;
};

const emojiPatternOf = (emojis: { shortcode?: string }[] | undefined): RegExp | null => {
  const codes = (emojis ?? [])
    .map((emoji) => emoji.shortcode?.trim())
    .filter((code): code is string => Boolean(code));
  if (!codes.length) {
    return null;
  }
  const escaped = codes.map((code) => code.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  return new RegExp(`:(?:${escaped.join("|")}):`, "g");
};

const stripCustomEmojiHtml = (html: string, pattern: RegExp | null): string => {
  if (!pattern) {
    return html;
  }
  return html.replace(
    /(<[^>]*>)|([^<]+)/g,
    (_match, tag: string | undefined, text: string | undefined) =>
      tag ?? (text ?? "").replace(pattern, "").replace(/ {2,}/g, " ")
  );
};

const stripCustomEmojiText = (text: string, pattern: RegExp | null): string =>
  (pattern ? text.replace(pattern, "") : text).replace(/\s+/g, " ").trim();

// Mastodon hides a link's scheme and long tail in spans the browser's cleaner
// would let through as text, and wraps names and tags in spans of their own.
export const mastodonHtml = (status: RawStatus, hasQuote: boolean): string => {
  const emojiPattern = emojiPatternOf(status.emojis);
  let html = (status.content ?? "")
    .replace(/<span\b([^>]*)>([^<]*)<\/span>/gi, (full, attrs: string, inner: string) => {
      if (hasClass(attrs, "invisible")) {
        return "";
      }
      if (hasClass(attrs, "ellipsis")) {
        return `${inner}…`;
      }
      return full;
    })
    .replace(/([@#])<span\b[^>]*>([^<]*)<\/span>/gi, "$1$2");
  if (hasQuote) {
    html = html.replace(/<p\b([^>]*)>[\s\S]*?<\/p>/gi, (full, attrs: string) =>
      hasClass(attrs, "quote-inline") ? "" : full
    );
  }
  html = stripCustomEmojiHtml(html, emojiPattern);
  const spoiler = status.spoiler_text ? stripCustomEmojiText(status.spoiler_text, emojiPattern) : "";
  if (spoiler) {
    html = `<p><strong>Content warning: ${escapeHtml(spoiler)}</strong></p>${html}`;
  }
  const options = (status.poll?.options ?? [])
    .map((option) => (option.title ? stripCustomEmojiText(option.title, emojiPattern) : ""))
    .filter(Boolean);
  if (options.length) {
    html += `<ul>${options.map((title) => `<li>${escapeHtml(title)}</li>`).join("")}</ul>`;
  }
  return html;
};

// Custom emoji arrive as ":shortcode:" in names; they read as noise.
const nameOf = (account: RawAccount) => {
  let name = account.display_name ?? "";
  for (const emoji of account.emojis ?? []) {
    if (emoji.shortcode) {
      name = name.replaceAll(`:${emoji.shortcode}:`, "");
    }
  }
  return name.replace(/\s+/g, " ").trim() || account.username || account.acct || "";
};

// "user@server" everywhere, as Mastodon shows it on a post's own page.
const handleOf = (acct: string | undefined, url: string | undefined, host: string) => {
  if (!acct) {
    return "";
  }
  return acct.includes("@") ? acct : `${acct}@${hostOf(url) ?? host}`;
};

const sizeOf = (media: RawMedia) => {
  const size = media.meta?.original ?? media.meta?.small;
  const width = count(size?.width);
  const height = count(size?.height);
  return width && height ? { width, height } : { width: 16, height: 9 };
};

const mediaOf = (media: RawMedia): XMedia | null => {
  const full = https(media.url) ?? https(media.remote_url);
  const preview = https(media.preview_url) ?? https(media.preview_remote_url);
  const alt = media.description?.trim() || undefined;
  if (media.type === "image" && full) {
    return { type: "photo", url: full, ...sizeOf(media), alt };
  }
  if ((media.type === "video" || media.type === "gifv") && full) {
    const duration = count(media.meta?.original?.duration) || undefined;
    return {
      type: media.type === "gifv" ? "gif" : "video",
      url: preview ?? full,
      video: full,
      ...sizeOf(media),
      duration,
      alt,
    };
  }
  return null;
};

const cardOf = (status: RawStatus): XLinkCard | undefined => {
  const title = status.card?.title?.trim();
  const domain = hostOf(https(status.card?.url))?.replace(/^www\./, "");
  return title && domain ? { title, domain, image: https(status.card?.image) } : undefined;
};

const isStatus = (value: unknown): value is RawStatus =>
  isObject(value) &&
  typeof value.id === "string" &&
  typeof value.created_at === "string" &&
  isObject(value.account);

const quotedStatusOf = (status: RawStatus): RawStatus | null => {
  const quote = status.quote;
  if (isStatus(quote)) {
    return quote;
  }
  if (isObject(quote)) {
    if (quote.state !== undefined && quote.state !== "accepted") {
      return null;
    }
    if (isStatus(quote.quoted_status)) {
      return quote.quoted_status;
    }
    if (isStatus(quote.status)) {
      return quote.status;
    }
  }
  if (isStatus(status.quoted_status)) {
    return status.quoted_status;
  }
  if (isObject(status.pleroma) && isStatus(status.pleroma.quote)) {
    return status.pleroma.quote;
  }
  return null;
};

const postOf = (status: RawStatus, host: string, depth = 0): XPost => {
  const account = status.account ?? {};
  const quotedStatus = depth === 0 ? quotedStatusOf(status) : null;
  const quoted = quotedStatus ? postOf(quotedStatus, host, depth + 1) : undefined;
  const media = (status.media_attachments ?? [])
    .map(mediaOf)
    .filter((item): item is XMedia => item !== null);
  return {
    id: status.id ?? "",
    author: {
      name: nameOf(account),
      handle: handleOf(account.acct, account.url, host),
      avatar: https(account.avatar_static) ?? https(account.avatar),
      isSquare: true,
      verified: null,
    },
    createdUtc: Math.floor((Date.parse(status.created_at ?? "") || 0) / 1000),
    html: mastodonHtml(status, Boolean(quoted)),
    likes: count(status.favourites_count),
    replies: count(status.replies_count),
    reposts: count(status.reblogs_count),
    media,
    card: media.length ? undefined : cardOf(status),
    quoted,
  };
};

// Who the post answers, when the post it answers isn't shown.
const replyingToOf = (status: RawStatus, host: string) => {
  const to = status.in_reply_to_account_id;
  if (!to) {
    return undefined;
  }
  if (to === status.account?.id) {
    return handleOf(status.account.acct, status.account.url, host);
  }
  const mention = status.mentions?.find((item) => item.id === to);
  return mention ? handleOf(mention.acct, mention.url, host) || undefined : undefined;
};

// The posts above, nearest first, each the parent of the one before it.
const parentChain = (status: RawStatus, ancestors: RawStatus[], host: string) => {
  const byId = new Map(ancestors.filter(isStatus).map((item) => [item.id, item]));
  const chain: RawStatus[] = [];
  for (
    let above = status.in_reply_to_id ? byId.get(status.in_reply_to_id) : undefined;
    above && chain.length < MAX_ANCESTORS;
    above = above.in_reply_to_id ? byId.get(above.in_reply_to_id) : undefined
  ) {
    chain.push(above);
  }
  let parent: XPost | undefined;
  for (const above of chain.toReversed()) {
    parent = { ...postOf(above, host, 1), parent };
  }
  return parent;
};

const signableMediaTarget = (
  raw: string | undefined,
  kind: MediaKind,
  ownHost?: string
): URL | null => {
  if (!raw) {
    return null;
  }
  const target = httpsTarget(raw);
  if (!target || !isPublicHost(target.hostname, ownHost)) {
    return null;
  }
  if (kind === "video") {
    if (ALLOWED_VIDEO_HOST.test(target.hostname) || REDDIT_VIDEO_PROXY_HOST.test(target.hostname)) {
      return null;
    }
    return target;
  }
  return ALLOWED_IMAGE_HOST.test(target.hostname) ? null : target;
};

// Exact media URLs (avatars, cards, images, and videos) the card uses that the
// proxy's static CDN allowlist doesn't already permit.
export const mediaUrlsOf = (thread: MastodonThread, ownHost?: string): string[] => {
  const urls = new Set<string>();
  const add = (raw: string | undefined, kind: MediaKind) => {
    const target = signableMediaTarget(raw, kind, ownHost);
    if (target) {
      if (urls.size < MAX_MEDIA_URLS) urls.add(target.href);
    }
  };
  const collect = (post: XPost | undefined) => {
    if (!post || urls.size >= MAX_MEDIA_URLS) {
      return;
    }
    add(post.author.avatar, "image");
    add(post.card?.image, "image");
    for (const item of post.media) {
      if (item.url !== item.video) add(item.url, "image");
      add(item.video, "video");
    }
  };
  collect(thread.post);
  collect(thread.post.quoted);
  for (let ancestor = thread.post.parent; ancestor && urls.size < MAX_MEDIA_URLS; ancestor = ancestor.parent) {
    collect(ancestor);
    collect(ancestor.quoted);
  }
  for (const reply of thread.replies) {
    if (urls.size >= MAX_MEDIA_URLS) {
      break;
    }
    collect(reply);
    collect(reply.quoted);
  }
  return [...urls];
};

// Rewrites approved Mastodon media URLs on a thread to stateless HMAC-signed
// /api/img proxy URLs before /api/mastodon responds.
export const signMastodonMedia = async (
  thread: MastodonThread,
  {
    key,
    ownHost,
    nowSeconds = Math.floor(Date.now() / 1000),
    ttlSeconds,
  }: { key?: string | null; ownHost?: string; nowSeconds?: number; ttlSeconds?: number }
): Promise<MastodonThread> => {
  if (!key) {
    return thread;
  }
  const signed = new Map<string, Promise<string>>();
  const sign = (raw: string | undefined, kind: MediaKind): Promise<string | undefined> => {
    const target = signableMediaTarget(raw, kind, ownHost);
    if (!target) {
      return Promise.resolve(raw);
    }
    const cacheKey = `${kind}\n${target.href}`;
    const existing = signed.get(cacheKey);
    if (existing) {
      return existing;
    }
    if (signed.size >= MAX_MEDIA_URLS) {
      return Promise.resolve(raw);
    }
    const promise = signMediaUrl(target, kind, key, { nowSeconds, ttlSeconds });
    signed.set(cacheKey, promise);
    return promise;
  };

  const signPost = async (post: XPost): Promise<XPost> => {
    const avatar = await sign(post.author.avatar, "image");
    const cardImage = post.card?.image ? await sign(post.card.image, "image") : undefined;
    const media = await Promise.all(
      post.media.map(async (item) => ({
        ...item,
        url: (await sign(item.url, "image")) ?? item.url,
        ...(item.video ? { video: await sign(item.video, "video") } : {}),
      }))
    );
    const parent = post.parent ? await signPost(post.parent) : undefined;
    const quoted = post.quoted ? await signPost(post.quoted) : undefined;
    return {
      ...post,
      author: { ...post.author, avatar },
      card: post.card ? { ...post.card, image: cardImage } : undefined,
      media,
      parent,
      quoted,
    };
  };

  const post = await signPost(thread.post);
  const replies = await Promise.all(thread.replies.map(signPost));
  return { ...thread, post, replies };
};

const validSourceUrl = (
  raw: string | null | undefined,
  host: string,
  statusId: string
): string | null => {
  const candidate = https(raw);
  if (!candidate) {
    return null;
  }
  let parsed: URL;
  try {
    parsed = new URL(candidate);
  } catch {
    return null;
  }
  if (parsed.protocol !== "https:" || parsed.port || parsed.username || parsed.password) {
    return null;
  }
  const parsedHost = parsed.hostname.toLowerCase();
  if (!isPublicHost(parsedHost)) {
    return null;
  }
  const ref = mastodonStatusFrom(parsed);
  if (!ref || ref.host !== host.toLowerCase() || ref.id !== statusId) {
    return null;
  }
  return `${parsed.origin}${parsed.pathname}`;
};

export const threadOf = (
  status: RawStatus,
  context: RawContext | null,
  host: string
): MastodonThread => {
  const post: XPost = {
    ...postOf(status, host),
    parent: parentChain(status, context?.ancestors ?? [], host),
    replyingTo: replyingToOf(status, host),
  };
  const replies = (context?.descendants ?? [])
    .filter((item) => isStatus(item) && item.in_reply_to_id === status.id)
    .slice(0, MAX_REPLIES)
    .map((item) => postOf(item, host, 1));
  const acct = status.account?.acct ?? "";
  const statusId = status.id ?? "";
  const isNumericId = /^\d+$/.test(statusId);
  const fallbackUrl = isNumericId
    ? `https://${host}/@${acct}/${statusId}`
    : `https://${host}/@${acct}/statuses/${statusId}`;
  return {
    post,
    replies,
    sourceUrl: validSourceUrl(status.url, host, statusId) ?? fallbackUrl,
  };
};

const statusUrl = (host: string, id: string) =>
  `https://${host}/api/v1/statuses/${encodeURIComponent(id)}`;

export const fetchMastodonThread = async (
  { host, id }: MastodonRef,
  verdicts: Verdicts
): Promise<MastodonThread> => {
  if (!(await isMastodonServer(host, verdicts))) {
    throw new UpstreamError(422, NOT_MASTODON);
  }
  const [found, context] = await Promise.all([
    getJson(statusUrl(host, id), MAX_STATUS_BYTES),
    getJson(`${statusUrl(host, id)}/context`, MAX_CONTEXT_BYTES).catch(() => null),
  ]);
  if (!isStatus(found)) {
    throw new UpstreamError(404, NOT_FOUND);
  }
  // A link to a boost shows the post that was boosted.
  if (isStatus(found.reblog)) {
    const original = found.reblog;
    const originalContext = await getJson(
      `${statusUrl(host, original.id ?? "")}/context`,
      MAX_CONTEXT_BYTES
    ).catch(() => null);
    return threadOf(original, originalContext as RawContext | null, host);
  }
  return threadOf(found, isObject(context) ? (context as RawContext) : null, host);
};

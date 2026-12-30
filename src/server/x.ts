import type { Poll, PollChoice } from "../types/poll";
import type { XAuthor, XLinkCard, XMedia, XPost, XVerified } from "../types/x";
import { MAX_VIDEO_BYTES } from "./img.ts";
import { JSON_HEADERS, UpstreamError } from "./upstream.ts";

// FxTwitter's public API, which has the whole text of a long post.
const FULL_TEXT_URL = "https://api.fxtwitter.com/status/";
const FULL_TEXT_TIMEOUT_MS = 4000;

// X's syndication endpoint, the one its embedded posts load from. It needs no
// key; the token is derived from the id the same way X's embed script does.
const SYNDICATION_URL = "https://cdn.syndication.twimg.com/tweet-result";

export const X_POST_ID = /^\d{1,25}$/;

const tokenFor = (id: string) =>
  ((Number(id) / 1e15) * Math.PI).toString(36).replace(/(0+|\.)/g, "");

type Indices = [number, number];

interface RawEntity {
  indices: Indices;
  text?: string;
  screen_name?: string;
  url?: string;
  display_url?: string;
}

interface RawUser {
  name: string;
  screen_name: string;
  profile_image_url_https?: string;
  profile_image_shape?: string;
  is_blue_verified?: boolean;
  verified?: boolean;
  verified_type?: string;
}

interface RawMedia {
  type: "photo" | "video" | "animated_gif";
  media_url_https: string;
  // The author's own description of the picture, when they wrote one.
  ext_alt_text?: unknown;
  original_info?: { width: number; height: number };
  video_info?: {
    duration_millis?: number;
    variants?: { content_type: string; url: string; bitrate?: number }[];
  };
}

interface RawCard {
  name?: string;
  url?: string;
  binding_values?: Record<
    string,
    { string_value?: string; boolean_value?: boolean; image_value?: { url: string } }
  >;
}

interface RawPost {
  __typename?: string;
  id_str: string;
  created_at: string;
  text: string;
  display_text_range?: Indices;
  entities?: {
    hashtags?: RawEntity[];
    user_mentions?: RawEntity[];
    urls?: RawEntity[];
    symbols?: RawEntity[];
    media?: RawEntity[];
  };
  user: RawUser;
  favorite_count?: number;
  conversation_count?: number;
  reply_count?: number;
  retweet_count?: number;
  mediaDetails?: RawMedia[];
  card?: RawCard;
  poll?: Poll;
  quoted_tweet?: RawPost;
  parent?: RawPost;
  // Set on a long post, whose text X cuts short.
  note_tweet?: { id: string };
  in_reply_to_screen_name?: string;
  // The post this one replies to, when only its id is known (from FxTwitter).
  parentId?: string;
  // The whole text of a long post, from FxTwitter.
  full?: FullText;
  // A Community Note, as X's own API sends it.
  birdwatch_pivot?: { subtitle?: RawNote };
  // A Community Note shown on the post, from FxTwitter.
  note?: CommunityNote;
  lang?: string;
}

// A note's links come as UTF-16 ranges: X's own entities, or FxTwitter's
// facets.
interface RawNote {
  text?: unknown;
  entities?: { fromIndex?: unknown; toIndex?: unknown }[];
  facets?: { type?: string; indices?: unknown }[];
}

interface CommunityNote {
  text: string;
  links: Indices[];
}

type FullText = Pick<RawPost, "text" | "display_text_range" | "entities">;

interface FxFacet {
  type: string;
  indices: Indices;
  original?: string;
  display?: string;
}

const HTML_ESCAPES: Record<string, string> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
};

const escapeHtml = (text: string) =>
  text.replace(/[&<>"']/g, (char) => HTML_ESCAPES[char]);

const NAMED_ENTITIES = new Map([
  ["amp", "&"],
  ["lt", "<"],
  ["gt", ">"],
  ["quot", '"'],
  ["apos", "'"],
  ["nbsp", "\u00a0"],
]);

const fromCodePoint = (code: number, entity: string) =>
  code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : entity;

// X's post text, and FxTwitter's raw_text, come HTML-escaped; undone in one
// pass so "&amp;lt;" stays "&lt;" and the text is escaped once.
const unescapeHtml = (text: string) =>
  text.replace(/&(?:#(\d+)|#x([\da-f]+)|([a-z]+));/gi, (entity, dec, hex, name) => {
    if (dec) {
      return fromCodePoint(Number(dec), entity);
    }
    if (hex) {
      return fromCodePoint(parseInt(hex, 16), entity);
    }
    return NAMED_ENTITIES.get(name.toLowerCase()) ?? entity;
  });

// Indices count code points, so the text is split the same way. Links are
// plain anchors with no href: the image needs the color, not the target, and
// a mention's href would keep a redacted handle in the page.
const postHtml = (post: RawPost, cardUrl?: string, isFull = false) => {
  const chars = Array.from(post.text);
  const [start, rangeEnd] = post.display_text_range ?? [0, chars.length];
  const { entities = {} } = post;
  // Attached media and a link shown as a card are drawn below, not as text.
  const firstMedia = entities.media?.[0]?.indices[0];
  let end = firstMedia !== undefined ? Math.min(rangeEnd, firstMedia) : rangeEnd;

  const links: Array<{ indices: Indices; text: string }> = [
    ...(entities.hashtags ?? []).map((tag) => ({
      indices: tag.indices,
      text: `#${tag.text}`,
    })),
    ...(entities.symbols ?? []).map((symbol) => ({
      indices: symbol.indices,
      text: `$${symbol.text}`,
    })),
    ...(entities.user_mentions ?? []).map((mention) => ({
      indices: mention.indices,
      text: `@${mention.screen_name}`,
    })),
    ...(entities.urls ?? []).flatMap((link) => {
      const isLast = chars.slice(link.indices[1], end).join("").trim() === "";
      if (cardUrl && link.url === cardUrl && isLast) {
        end = Math.min(end, link.indices[0]);
        return [];
      }
      return [{ indices: link.indices, text: link.display_url ?? link.url ?? "" }];
    }),
  ]
    .filter(({ indices: [from, to] }) => from >= start && to <= end)
    .sort((a, b) => a.indices[0] - b.indices[0]);

  let html = "";
  let at = start;
  for (const link of links) {
    if (link.indices[0] < at) {
      continue;
    }
    html += escapeHtml(unescapeHtml(chars.slice(at, link.indices[0]).join("")));
    html += `<a>${escapeHtml(link.text)}</a>`;
    at = link.indices[1];
  }
  html += escapeHtml(unescapeHtml(chars.slice(at, end).join("")));
  html = html.trim();
  if (post.note_tweet && !isFull && html) {
    html += "…";
  }

  if (!html) {
    return "";
  }
  return html
    .split(/\n{2,}/)
    .map((paragraph) => `<p>${paragraph.replace(/\n/g, "<br>")}</p>`)
    .join("");
};

const isIndices = (value: unknown): value is Indices =>
  Array.isArray(value) &&
  value.length === 2 &&
  value.every((index) => Number.isInteger(index) && index >= 0) &&
  value[0] < value[1];

const noteOf = (raw?: RawNote | null): CommunityNote | undefined => {
  if (typeof raw?.text !== "string" || !raw.text.trim()) {
    return undefined;
  }
  const ranges = [
    ...(Array.isArray(raw.facets) ? raw.facets : [])
      .filter((facet) => facet?.type === "url")
      .map((facet) => facet.indices),
    ...(Array.isArray(raw.entities) ? raw.entities : []).map((entity) => [
      entity?.fromIndex,
      entity?.toIndex,
    ]),
  ];
  const { text } = raw;
  return {
    text,
    links: ranges
      .filter(isIndices)
      .filter(([, to]) => to <= text.length)
      .sort((a, b) => a[0] - b[0]),
  };
};

// The note's text with its links marked, as the post's own text is.
const noteHtml = ({ text, links }: CommunityNote) => {
  let html = "";
  let at = 0;
  for (const [from, to] of links) {
    if (from < at) {
      continue;
    }
    html += escapeHtml(unescapeHtml(text.slice(at, from)));
    html += `<a>${escapeHtml(unescapeHtml(text.slice(from, to)))}</a>`;
    at = to;
  }
  html += escapeHtml(unescapeHtml(text.slice(at)));
  return html
    .trim()
    .split(/\n{2,}/)
    .map((paragraph) => `<p>${paragraph.replace(/\n/g, "<br>")}</p>`)
    .join("");
};

const verifiedOf = (user: RawUser): XVerified => {
  if (user.verified_type === "Business") {
    return "business";
  }
  if (user.verified_type === "Government") {
    return "government";
  }
  return user.is_blue_verified || user.verified ? "blue" : null;
};

// The listed picture is 48px; the 400px one stays sharp in a 3x export.
const authorOf = (user: RawUser): XAuthor => ({
  name: user.name,
  handle: user.screen_name,
  avatar: user.profile_image_url_https?.replace(/_normal(\.\w+)$/, "_400x400$1"),
  isSquare: user.profile_image_shape === "Square",
  verified: verifiedOf(user),
});

// An export downloads the whole MP4 (through the media cache), so it gets the
// sharpest one that stays around this size, in bits: up to 60 seconds at the
// top bitrate for everyone, and 720p for a 5-minute video for the accounts
// allowed long videos (longVideo, picked in the browser). Nothing over the
// media proxy's cap is offered; without a length, the smallest one is.
const MAX_VIDEO_BITS = 200_000_000;
const MAX_LONG_VIDEO_BITS = 700_000_000;
const MAX_BITRATE = 2_500_000;
const PROXY_CAP_BITS = MAX_VIDEO_BYTES * 8;

interface RawVariant {
  bitrate?: number;
  content_type?: string;
  url?: string;
}

export const pickVariant = (variants: RawVariant[], seconds: number, maxBits: number) => {
  const mp4s = variants
    .filter((variant) => variant.content_type === "video/mp4" && variant.url)
    .sort((a, b) => (a.bitrate ?? 0) - (b.bitrate ?? 0));
  if (seconds <= 0) {
    return mp4s[0]?.url;
  }
  const limit = Math.min(MAX_BITRATE, Math.min(maxBits, PROXY_CAP_BITS) / seconds);
  const pick = mp4s.findLast((variant) => (variant.bitrate ?? 0) <= limit) ?? mp4s[0];
  return pick && (pick.bitrate ?? 0) * seconds <= PROXY_CAP_BITS ? pick.url : undefined;
};

const videosOf = (item: RawMedia) => {
  const seconds = (item.video_info?.duration_millis ?? 0) / 1000;
  const variants = item.video_info?.variants ?? [];
  const video = pickVariant(variants, seconds, MAX_VIDEO_BITS);
  const longVideo = pickVariant(variants, seconds, MAX_LONG_VIDEO_BITS);
  return { video, longVideo: longVideo !== video ? longVideo : undefined };
};

// Plain text, kept short; it only ever goes into alt text.
const altOf = (value: unknown) =>
  typeof value === "string" && value.trim() ? value.trim().slice(0, 1000) : undefined;

const mediaOf = (media: RawMedia[] = []): XMedia[] =>
  media.map((item) => ({
    type:
      item.type === "animated_gif" ? "gif" : item.type === "video" ? "video" : "photo",
    url: item.media_url_https,
    width: item.original_info?.width ?? 16,
    height: item.original_info?.height ?? 9,
    ...(item.type === "photo" ? {} : videosOf(item)),
    duration: item.video_info?.duration_millis ? item.video_info.duration_millis / 1000 : undefined,
    alt: altOf(item.ext_alt_text),
  }));

const CARD_IMAGES = [
  "summary_photo_image_large",
  "photo_image_full_size_large",
  "thumbnail_image_large",
  "player_image_large",
];

const cardOf = (card?: RawCard): XLinkCard | undefined => {
  const values = card?.binding_values;
  const title = values?.title?.string_value;
  if (!values || !title) {
    return undefined;
  }
  return {
    title,
    domain: values.vanity_url?.string_value ?? values.domain?.string_value ?? "",
    image: CARD_IMAGES.map((key) => values[key]?.image_value?.url).find(Boolean),
  };
};

const parseCount = (value: unknown): number | undefined => {
  if (typeof value === "number" && Number.isFinite(value) && value >= 0) {
    return Math.floor(value);
  }
  if (typeof value === "string" && /^\d+$/.test(value.trim())) {
    return Number(value.trim());
  }
  return undefined;
};

const pollStatusFromEnd = (endUtc: string | undefined, now = Date.now()): string | undefined => {
  if (!endUtc) {
    return undefined;
  }
  const endMs = Date.parse(endUtc);
  if (!Number.isFinite(endMs)) {
    return undefined;
  }
  const diffMs = endMs - now;
  if (diffMs <= 0) {
    return "Final results";
  }
  const minutes = Math.ceil(diffMs / 60_000);
  if (minutes < 60) {
    return `${minutes} ${minutes === 1 ? "minute" : "minutes"} left`;
  }
  const hours = Math.floor(minutes / 60);
  if (hours < 24) {
    return `${hours} ${hours === 1 ? "hour" : "hours"} left`;
  }
  const days = Math.floor(hours / 24);
  return `${days} ${days === 1 ? "day" : "days"} left`;
};

const pollOf = (card?: RawCard): Poll | undefined => {
  const values = card?.binding_values;
  if (!values) {
    return undefined;
  }
  const choices: PollChoice[] = [];
  for (let i = 1; i <= 4; i += 1) {
    const label = values[`choice${i}_label`]?.string_value?.trim();
    if (!label) {
      continue;
    }
    const votes = parseCount(values[`choice${i}_count`]?.string_value);
    choices.push(votes !== undefined ? { label, votes } : { label });
  }
  if (!choices.length) {
    return undefined;
  }
  const hasCounts = choices.some((choice) => choice.votes !== undefined);
  const hasAllCounts = choices.every((choice) => choice.votes !== undefined);
  const isPartial = hasCounts && !hasAllCounts;
  const totalVotes =
    !isPartial && hasCounts
      ? choices.reduce((sum, choice) => sum + (choice.votes ?? 0), 0)
      : undefined;
  const status = values.counts_are_final?.boolean_value
    ? "Final results"
    : pollStatusFromEnd(values.end_datetime_utc?.string_value);
  return {
    choices,
    ...(totalVotes !== undefined ? { totalVotes } : {}),
    ...(status ? { status } : {}),
    ...(isPartial ? { isPartial: true } : {}),
  };
};

// A quote shows no quote of its own, and no parent: only the main post and the
// posts above it in the thread carry one.
type Level = "main" | "parent" | "quote";

const toPost = (raw: RawPost, level: Level = "main"): XPost => {
  const poll = raw.poll ?? pollOf(raw.card);
  const card = poll ? undefined : cardOf(raw.card);
  const note = raw.note ?? noteOf(raw.birdwatch_pivot?.subtitle);
  return {
    id: raw.id_str,
    author: authorOf(raw.user),
    createdUtc: Math.floor(Date.parse(raw.created_at) / 1000),
    html: postHtml(raw, card ? raw.card?.url : undefined),
    fullHtml: raw.full && postHtml({ ...raw, ...raw.full }, card ? raw.card?.url : undefined, true),
    likes: raw.favorite_count ?? 0,
    replies: raw.conversation_count ?? raw.reply_count ?? 0,
    reposts: raw.retweet_count,
    media: mediaOf(raw.mediaDetails),
    card,
    poll,
    replyingTo: raw.in_reply_to_screen_name,
    lang: typeof raw.lang === "string" ? raw.lang : undefined,
    communityNote: note && level === "main" ? noteHtml(note) : undefined,
    quoted:
      raw.quoted_tweet && level !== "quote" ? toPost(raw.quoted_tweet, "quote") : undefined,
    parent: raw.parent && level !== "quote" ? toPost(raw.parent, "parent") : undefined,
  };
};

// X's embed endpoint started refusing outside callers in December 2026, so
// FxTwitter stands in whenever it fails.
// FxTwitter's /2 route refuses some hosts (Cloudflare's among them), so the
// plain /status route, which carries the same post, is tried after it.
const fetchFxJson = async <T>(url: string, id: string): Promise<T | null> => {
  const res = await fetch(url + id, {
    headers: JSON_HEADERS,
    signal: AbortSignal.timeout(8000),
  }).catch(() => null);
  if (res?.status === 404) {
    throw new UpstreamError(404, "That post is not available. It may be deleted, private or age-restricted.");
  }
  return res?.ok ? ((await res.json().catch(() => null)) as T | null) : null;
};

const fetchFxRaw = async (id: string, xStatus?: number): Promise<RawPost> => {
  const v2 = (await fetchFxJson<{ status?: FxStatus }>(NOTE_URL, id))?.status;
  const tweet = v2 ?? statusOfFxTweet((await fetchFxJson<{ tweet?: FxTweet }>(FULL_TEXT_URL, id))?.tweet);
  const data = tweet && rawOfFx(tweet);
  if (!data) {
    throw new UpstreamError(502, xStatus ? `X returned ${xStatus}.` : "Could not reach X.");
  }
  return data;
};

const fetchRaw = async (id: string): Promise<RawPost> => {
  const url = new URL(SYNDICATION_URL);
  url.searchParams.set("id", id);
  url.searchParams.set("lang", "en");
  url.searchParams.set("token", tokenFor(id));

  const res = await fetch(url, { headers: JSON_HEADERS, signal: AbortSignal.timeout(8000) }).catch(
    () => null,
  );
  if (res?.status === 404) {
    throw new UpstreamError(404, "X could not find that post.");
  }
  if (!res?.ok) {
    return fetchFxRaw(id, res?.status);
  }
  const data = (await res.json().catch(() => null)) as RawPost | null;
  if (data?.__typename === "TweetTombstone") {
    throw new UpstreamError(404, "That post is not available. It may be deleted, private or age-restricted.");
  }
  if (!data?.id_str || !data.user) {
    throw new UpstreamError(404, "X could not find that post.");
  }
  return data;
};

// What a facet should cover in the text, to tell whether its positions count
// code points, as X's do, or UTF-16 units.
const FACET_PREFIXES: Record<string, string> = { hashtag: "#", cashtag: "$", mention: "@" };

const facetText = (facet: FxFacet) =>
  Object.hasOwn(FACET_PREFIXES, facet.type)
    ? `${FACET_PREFIXES[facet.type]}${facet.original}`
    : facet.original;

const codePointIndex = (text: string, units: number) =>
  Array.from(text.slice(0, units)).length;

// FxTwitter's facets as the entities postHtml reads. A facet whose positions
// don't cover its own text is left out, and so are media links, which can
// point into the cut-short text.
const entitiesOf = (text: string, facets: FxFacet[]): RawPost["entities"] => {
  const chars = Array.from(text);
  const entities = {
    hashtags: [] as RawEntity[],
    user_mentions: [] as RawEntity[],
    urls: [] as RawEntity[],
    symbols: [] as RawEntity[],
  };
  for (const facet of facets) {
    if (!Array.isArray(facet?.indices)) {
      continue;
    }
    const expected = facetText(facet);
    let indices: Indices = facet.indices;
    if (chars.slice(indices[0], indices[1]).join("") !== expected) {
      if (text.slice(indices[0], indices[1]) !== expected) {
        continue;
      }
      indices = [codePointIndex(text, indices[0]), codePointIndex(text, indices[1])];
    }
    const original = facet.original ?? "";
    if (facet.type === "hashtag") {
      entities.hashtags.push({ indices, text: original });
    } else if (facet.type === "cashtag") {
      entities.symbols.push({ indices, text: original });
    } else if (facet.type === "mention") {
      entities.user_mentions.push({ indices, screen_name: original });
    } else if (facet.type === "url") {
      entities.urls.push({ indices, url: original, display_url: facet.display });
    }
  }
  return entities;
};

// Both texts are HTML-escaped, so a cut-short prefix full of & and < can
// look longer than it is. Compare code points after undoing that, or a long
// post keeps the truncated text.
const isLongerText = (full: string, truncated: string) =>
  Array.from(unescapeHtml(full)).length > Array.from(unescapeHtml(truncated)).length;

// Best effort: without it, a long post keeps X's cut-short text.
const fetchFullText = async (post: RawPost): Promise<FullText | undefined> => {
  try {
    const res = await fetch(FULL_TEXT_URL + post.id_str, {
      headers: JSON_HEADERS,
      signal: AbortSignal.timeout(FULL_TEXT_TIMEOUT_MS),
    });
    const body = (await res.json()) as {
      tweet?: {
        raw_text?: { text?: unknown; display_text_range?: Indices; facets?: unknown };
      };
    };
    const raw = body.tweet?.raw_text;
    if (!res.ok || typeof raw?.text !== "string" || !isLongerText(raw.text, post.text)) {
      return undefined;
    }
    return {
      text: raw.text,
      display_text_range: raw.display_text_range,
      entities: entitiesOf(raw.text, Array.isArray(raw.facets) ? raw.facets : []),
    };
  } catch {
    return undefined;
  }
};

const addFullText = async (post?: RawPost) => {
  if (post?.note_tweet) {
    post.full = await fetchFullText(post);
  }
};

const NOTE_URL = "https://api.fxtwitter.com/2/status/";
const NOTE_TIMEOUT_MS = 4000;

// X's embed API leaves Community Notes out, so they come from FxTwitter. Best
// effort: without it, the post is shown without its note.
const fetchNote = async (id: string): Promise<CommunityNote | undefined> => {
  try {
    const res = await fetch(NOTE_URL + id, {
      headers: JSON_HEADERS,
      signal: AbortSignal.timeout(NOTE_TIMEOUT_MS),
    });
    if (!res.ok) {
      return undefined;
    }
    const body = (await res.json()) as { status?: { community_note?: RawNote | null } };
    return noteOf(body.status?.community_note);
  } catch {
    return undefined;
  }
};

// How many posts above the one being imaged are loaded, nearest first. Enough
// to reach the start of most reply chains without fanning out much further.
export const MAX_ANCESTORS = 3;

// X sends the parent without the post it quotes, and a quote without the
// mark of a long post, so both are loaded on their own. If that fails, the
// version X sent is still good enough to show.
export const fetchXPost = async (id: string): Promise<XPost> => {
  const data = await fetchRaw(id);
  const reload = (post?: RawPost) =>
    post && fetchRaw(post.id_str).catch(() => post);
  // Each loaded parent arrives with its own parent, so the thread is walked
  // one post at a time. A parent that fails to load has no parent of its own,
  // which ends the walk there.
  const loadAncestors = async () => {
    let child: RawPost = data;
    for (let i = 0; i < MAX_ANCESTORS; i++) {
      const sent = child.parent;
      const parentId = sent?.id_str ?? child.parentId;
      if (!parentId) {
        return;
      }
      const parent = await fetchRaw(parentId).catch(() => sent);
      child.parent = parent;
      if (!parent) {
        return;
      }
      child = parent;
    }
    child.parent = undefined;
  };
  [, data.quoted_tweet, data.note] = await Promise.all([
    loadAncestors(),
    reload(data.quoted_tweet),
    data.note ?? fetchNote(data.id_str),
  ]);
  // Full text only for the post being imaged — parent/quoted keep syndication's
  // short form so one load does not fan out to three FxTwitter status calls.
  await addFullText(data);
  return toPost(data);
};

interface FxMedia {
  type?: string;
  url?: string;
  thumbnail_url?: string;
  width?: number;
  height?: number;
  duration?: number;
  altText?: unknown;
  formats?: { url?: string; bitrate?: number; container?: string }[];
}

interface FxPoll {
  choices?: { label?: unknown; count?: unknown }[];
  total_votes?: unknown;
  ends_at?: unknown;
  time_left_en?: unknown;
}

interface FxStatus {
  id?: string;
  created_timestamp?: number;
  raw_text?: { text?: unknown; display_text_range?: Indices; facets?: unknown };
  author?: {
    name?: string;
    screen_name?: string;
    avatar_url?: string;
    verification?: { verified?: boolean; type?: string };
  };
  likes?: number;
  replies?: number;
  reposts?: number;
  media?: { all?: FxMedia[] };
  lang?: string;
  replying_to?: { screen_name?: string; status?: string } | null;
  quote?: FxStatus;
  card?: { url?: string; title?: string; domain?: string; image?: { url?: string } } | null;
  poll?: FxPoll | null;
  community_note?: RawNote | null;
}

// A post from FxTwitter's /status route: its reply target is a screen name
// and an id, and its card is only a type.
type FxTweet = Omit<FxStatus, "replying_to" | "card"> & {
  replying_to?: string | null;
  replying_to_status?: string;
};

const statusOfFxTweet = (tweet: FxTweet | undefined): FxStatus | undefined =>
  tweet && {
    ...tweet,
    replying_to: tweet.replying_to ? { screen_name: tweet.replying_to, status: tweet.replying_to_status } : null,
    card: null,
  };

const REPLIES_URL = "https://api.fxtwitter.com/2/conversation/";
// Cap conversation fan-out: enough for a thread image, not a scrape dump.
export const MAX_REPLIES = 10;

const cardOfFx = (card: FxStatus["card"]): RawCard | undefined =>
  card?.title
    ? {
        url: card.url,
        binding_values: {
          title: { string_value: card.title },
          domain: { string_value: card.domain ?? "" },
          ...(card.image?.url ? { summary_photo_image_large: { image_value: { url: card.image.url } } } : {}),
        },
      }
    : undefined;

const pollOfFx = (poll: FxStatus["poll"]): Poll | undefined => {
  if (!poll || !Array.isArray(poll.choices)) {
    return undefined;
  }
  const choices: PollChoice[] = [];
  for (const choice of poll.choices) {
    const label = typeof choice?.label === "string" ? choice.label.trim() : "";
    if (!label) {
      continue;
    }
    const votes = parseCount(choice.count);
    choices.push(votes !== undefined ? { label, votes } : { label });
  }
  if (!choices.length) {
    return undefined;
  }
  const parsedTotal = parseCount(poll.total_votes);
  const hasCounts = choices.some((choice) => choice.votes !== undefined);
  const hasAllCounts = choices.every((choice) => choice.votes !== undefined);
  const isPartial = parsedTotal === undefined && hasCounts && !hasAllCounts;
  const totalVotes =
    parsedTotal ??
    (!isPartial && hasCounts
      ? choices.reduce((sum, choice) => sum + (choice.votes ?? 0), 0)
      : undefined);
  const status =
    (typeof poll.time_left_en === "string" && poll.time_left_en.trim()) ||
    (typeof poll.ends_at === "string" ? pollStatusFromEnd(poll.ends_at) : undefined);
  return {
    choices,
    ...(totalVotes !== undefined ? { totalVotes } : {}),
    ...(status ? { status } : {}),
    ...(isPartial ? { isPartial: true } : {}),
  };
};

// A post from FxTwitter, in the shape X's own posts arrive in, so it is
// turned into HTML the same way. Its leading @mentions fall outside the
// displayed range, as on X.
const rawOfFx = (status: FxStatus): RawPost | undefined => {
  const text = status.raw_text?.text;
  const { author } = status;
  if (!status.id || typeof text !== "string" || !author?.screen_name) {
    return undefined;
  }
  const verifiedType = author.verification?.type;
  return {
    id_str: status.id,
    created_at: new Date((status.created_timestamp ?? 0) * 1000).toISOString(),
    text,
    display_text_range: status.raw_text?.display_text_range,
    entities: entitiesOf(text, Array.isArray(status.raw_text?.facets) ? status.raw_text.facets : []),
    user: {
      name: author.name ?? author.screen_name,
      screen_name: author.screen_name,
      // The small listed size, which authorOf swaps for the 400px one.
      profile_image_url_https: author.avatar_url?.replace(/_\d+x\d+(\.\w+)$/, "_normal$1"),
      is_blue_verified: Boolean(author.verification?.verified),
      verified_type:
        verifiedType === "business" ? "Business" : verifiedType === "government" ? "Government" : undefined,
    },
    lang: status.lang,
    favorite_count: status.likes,
    conversation_count: status.replies,
    retweet_count: status.reposts,
    in_reply_to_screen_name: status.replying_to?.screen_name,
    parentId: status.replying_to?.status,
    card: cardOfFx(status.card),
    poll: pollOfFx(status.poll),
    quoted_tweet: status.quote ? rawOfFx(status.quote) : undefined,
    note: noteOf(status.community_note),
    mediaDetails: (status.media?.all ?? []).flatMap((item): RawMedia[] => {
      const isPhoto = item.type === "photo";
      const url = isPhoto ? item.url?.replace(/\?.*$/, "") : item.thumbnail_url;
      if (!url?.startsWith("https://")) {
        return [];
      }
      return [
        {
          type: isPhoto ? "photo" : item.type === "gif" ? "animated_gif" : "video",
          media_url_https: url,
          ext_alt_text: item.altText,
          original_info: item.width && item.height ? { width: item.width, height: item.height } : undefined,
          video_info: isPhoto
            ? undefined
            : {
                duration_millis: item.duration ? Math.round(item.duration * 1000) : undefined,
                variants: (item.formats ?? []).flatMap((format) =>
                  format.url && format.container === "mp4"
                    ? [{ content_type: "video/mp4", url: format.url, bitrate: format.bitrate }]
                    : [],
                ),
              },
        },
      ];
    }),
  };
};

// The replies to a post, in the order X ranks them. X's embed API has none,
// so they come from FxTwitter.
export const fetchXReplies = async (id: string): Promise<XPost[]> => {
  const res = await fetch(REPLIES_URL + id, {
    headers: JSON_HEADERS,
    signal: AbortSignal.timeout(8000),
  }).catch(() => null);
  if (!res?.ok) {
    throw new UpstreamError(502, "Could not load the replies.");
  }
  const body = (await res.json().catch(() => null)) as { replies?: unknown } | null;
  const replies = Array.isArray(body?.replies) ? (body.replies as FxStatus[]) : [];
  return replies
    .map(rawOfFx)
    .filter((raw): raw is RawPost => raw !== undefined)
    .slice(0, MAX_REPLIES)
    .map((raw) => toPost(raw, "quote"));
};

const TRANSLATE_URL = "https://api.fxtwitter.com/status/";
const TRANSLATE_TIMEOUT_MS = 8000;

export const TRANSLATE_LANG = /^[a-z]{2,3}(-[a-z]{2,4})?$/;

export interface XTranslation {
  html: string;
  // The language X detected the post in.
  from: string;
}

const TRANSLATED_LINK = /https?:\/\/[\w\-.~:/?#[\]@!$&'()*+,;=%]*[\w\-~/#=&%+]|(?<![\p{L}\p{N}_@#＠＃&])(?:[@＠]\w{1,15}|[#＃](?=[\p{N}_]*\p{L})[\p{L}\p{N}_]+)|(?<![\p{L}\p{N}_$])\$[A-Za-z]{1,6}\b/gu;

// How X shows a link it has no display text for: no scheme, cut short.
const shortUrl = (url: string) => {
  const bare = url.replace(/^https?:\/\/(www\.)?/, "");
  return bare.length > 26 ? `${bare.slice(0, 25)}…` : bare;
};

// X's translation is plain text with links written out, so they are marked
// the way postHtml marks them: a link shown as a card is left out, and others
// keep X's display text when the post has it.
export const translationHtml = (
  text: string,
  displays: ReadonlyMap<string, string> = new Map(),
  cardUrl?: string
) => {
  let plain = text.trim();
  if (cardUrl && plain.endsWith(cardUrl)) {
    plain = plain.slice(0, -cardUrl.length).trimEnd();
  }
  let html = "";
  let at = 0;
  for (const match of plain.matchAll(TRANSLATED_LINK)) {
    const [token] = match;
    const label = /^https?:/.test(token) ? (displays.get(token) ?? shortUrl(token)) : token;
    html += escapeHtml(plain.slice(at, match.index));
    html += `<a>${escapeHtml(label)}</a>`;
    at = match.index + token.length;
  }
  html += escapeHtml(plain.slice(at));
  html = html.trim();
  if (!html) {
    return "";
  }
  return html
    .split(/\n{2,}/)
    .map((paragraph) => `<p>${paragraph.replace(/\n/g, "<br>")}</p>`)
    .join("");
};

// X's own translation of a post (made by Grok, as on x.com), which X's embed
// API leaves out, so it comes from FxTwitter. Null when X has none.
export const fetchXTranslation = async (
  id: string,
  lang: string
): Promise<XTranslation | null> => {
  const res = await fetch(`${TRANSLATE_URL}${id}/${lang}`, {
    headers: JSON_HEADERS,
    signal: AbortSignal.timeout(TRANSLATE_TIMEOUT_MS),
  }).catch(() => null);
  if (res?.status === 404) {
    throw new UpstreamError(404, "X could not find that post.");
  }
  if (!res?.ok) {
    throw new UpstreamError(502, "Could not load the translation.");
  }
  const body = (await res.json().catch(() => null)) as {
    tweet?: {
      translation?: { text?: unknown; source_lang?: unknown };
      raw_text?: { facets?: unknown };
      card?: { url?: unknown };
    };
  } | null;
  const translation = body?.tweet?.translation;
  if (typeof translation?.text !== "string" || !translation.text.trim()) {
    return null;
  }
  const facets = Array.isArray(body?.tweet?.raw_text?.facets)
    ? (body.tweet.raw_text.facets as (FxFacet & { replacement?: unknown })[])
    : [];
  const displays = new Map(
    facets.flatMap((facet) =>
      facet?.type === "url" && typeof facet.replacement === "string" && facet.display
        ? [[facet.replacement, facet.display] as const]
        : []
    )
  );
  const cardUrl = body?.tweet?.card?.url;
  const html = translationHtml(
    translation.text,
    displays,
    typeof cardUrl === "string" ? cardUrl : undefined
  );
  if (!html) {
    return null;
  }
  return {
    html,
    from: typeof translation.source_lang === "string" ? translation.source_lang : "",
  };
};

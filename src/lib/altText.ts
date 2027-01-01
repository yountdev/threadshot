import { applyCensoring } from "./censorText.ts";
import type { HnComment, HnStory } from "../types/hn";
import type { Poll } from "../types/poll";
import type { RedditComment, RedditSubmission } from "../types/reddit";
import type { XMedia, XPost } from "../types/x";
import { escapeHtml } from "./escapeHtml.ts";
import { PLATFORM_NAMES } from "./platforms.ts";
import { sanitizeHtml } from "./sanitizeHtml.ts";

import { pollDisplay } from "./pollData.ts";
import { type XTextOptions, xPostHtml } from "./xTranslate.ts";

// Alt text for an export, and a file name made from the same words. Both are
// built from the post and the editor's choices, so what is redacted or left
// out of the picture is left out of them too.

// Most apps cap alt text near here (X at 1,000 characters).
export const ALT_TEXT_MAX = 1000;
const MAIN_TEXT_MAX = 420;
const SIDE_TEXT_MAX = 160;
const SLUG_MAX = 60;
const FILE_SUFFIX = "threadshot";
const REDACTED = "[redacted]";
// The marker with whatever prefix it kept, so "r/" or "@" don't end up alone.
const REDACTED_NAME = /(?:\b[ru]\/|@)?\[redacted\]/gi;

export interface AltOptions extends XTextOptions {
  isCensorUsernames: boolean;
  isCensorSubreddits: boolean;
  postBody: "full" | "snippet" | "off";
  bodySnippet: string | null;
  showParentPost: boolean;
  showCommunityNote: boolean;
  showQuotedPost: boolean;
  hiddenMedia: string[];
}

export interface AltResult {
  text: string;
  slug: string;
}

// A redacted name is masked text inside a span, so it becomes a marker before
// the tags go. The masked letters themselves never reach the alt text.
const REDACTED_SPAN = /<span class="redacted"[^>]*>[\s\S]*?<\/span>/g;
const ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
};

export const htmlToText = (html: string) =>
  html
    .replace(REDACTED_SPAN, REDACTED)
    .replace(/<br\s*\/?>|<\/(?:p|li|h\d|blockquote|pre|tr)>/gi, "\n")
    .replace(/<[^>]*>/g, "")
    .replace(/&(#x[\da-f]+|#\d+|\w+);/gi, (entity, code: string) => {
      if (code[0] === "#") {
        const point =
          code[1].toLowerCase() === "x"
            ? parseInt(code.slice(2), 16)
            : Number(code.slice(1));
        return Number.isFinite(point) && point > 0 && point <= 0x10ffff
          ? String.fromCodePoint(point)
          : "";
      }
      return ENTITIES[code.toLowerCase()] ?? entity;
    })
    .replace(/\s*\n\s*/g, "\n")
    .replace(/[^\S\n]+/g, " ")
    .trim();

// Cut at a word where one is close, so a quote never ends mid-word.
export const clip = (text: string, max: number) => {
  const flat = text.replace(/\s+/g, " ").trim();
  if (flat.length <= max) {
    return flat;
  }
  const cut = flat.slice(0, max - 1);
  const space = cut.lastIndexOf(" ");
  return `${(space > max * 0.6 ? cut.slice(0, space) : cut).replace(/[\s,;:.!?-]+$/, "")}…`;
};

// A post that is all one quotation would end up in two sets of quotes.
const WRAPPED = /^["“”'‘’](.+)["“”'‘’]$/s;
const unwrap = (text: string) => {
  const inner = text.match(WRAPPED)?.[1];
  return inner && !/["“”]/.test(inner) ? inner.trim() : text;
};

// Quoted words closing a sentence, with the full stop inside the quotes as a
// person would write it. Text that already ends a sentence keeps its own mark.
const said = (text: string, max: number) => {
  const words = clip(unwrap(text), max);
  return `“${words}${/[.!?…]$/.test(words) ? "" : "."}”`;
};

// "Name (@handle): “words.”" or the same without the words.
const withWords = (lead: string, text: string, max: number) =>
  text ? `${lead}: ${said(text, max)}` : `${lead}.`;

// Only the stand-in phrases: names keep the case their owner gave them.
const capitalize = (text: string) =>
  /^(?:a |someone)/.test(text) ? text.charAt(0).toUpperCase() + text.slice(1) : text;

const plural = (count: number, one: string, many = `${one}s`) =>
  `${count === 1 ? "a" : count} ${count === 1 ? one : many}`;

const listed = (parts: string[]) =>
  parts.length < 2
    ? parts.join("")
    : `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}`;

export interface MediaDetail {
  kind: "photo" | "video" | "gif";
  // The author's own description, when the platform gives one.
  alt?: string;
  seconds?: number;
}

const LABELS = { photo: "photo", video: "video", gif: "GIF" } as const;

const lengthOf = (seconds: number) =>
  seconds < 90
    ? `${Math.max(1, Math.round(seconds))}-second`
    : `${Math.round(seconds / 60)}-minute`;

// "a photo", "2 photos and a GIF", "a 42-second video".
const mediaWords = (media: MediaDetail[]) => {
  if (media.length === 1 && media[0].kind === "video" && media[0].seconds) {
    return `a ${lengthOf(media[0].seconds)} video`;
  }
  return listed(
    (["photo", "video", "gif"] as const).flatMap((kind) => {
      const count = media.filter((item) => item.kind === kind).length;
      return count ? [plural(count, LABELS[kind])] : [];
    }),
  );
};

// The author's alt text for each picture that has one.
const mediaAlts = (media: MediaDetail[], max: number) => {
  const described = media.filter((item) => item.alt);
  return described.map((item, index) => {
    const label = LABELS[item.kind].replace(/^p|^v/, (first) => first.toUpperCase());
    const name = described.length > 1 ? `${label} ${index + 1}` : label;
    const alt = clip(item.alt ?? "", max);
    return `${name} description: ${alt}${/[.!?…]$/.test(alt) ? "" : "."}`;
  });
};

const xMedia = (media: XMedia[], hidden: string[]): MediaDetail[] =>
  media
    .filter((item) => !hidden.includes(item.url))
    .map((item) => ({ kind: item.type, alt: item.alt, seconds: item.duration }));

const pollSummary = (poll: Poll, unit: "vote" | "point", label = "Poll") => {
  const choices = poll.choices.map((choice) => {
    const text = clip(choice.label, 80);
    if (typeof choice.votes === "number") {
      return `${text} (${choice.votes} ${choice.votes === 1 ? unit : `${unit}s`})`;
    }
    return text;
  });
  const display = pollDisplay(poll);
  const details: string[] = [];
  if (typeof display.total === "number" && display.total > 0) {
    details.push(`${display.total} ${display.total === 1 ? unit : `${unit}s`} total`);
  }
  if (display.isPartial) {
    details.push("partial results");
  }
  if (poll.status && !(display.isPartial && /^final results$/i.test(poll.status.trim()))) {
    details.push(poll.status);
  }
  const suffix = details.length ? `; ${details.join(", ")}` : "";
  return `${label}: ${choices.join(", ")}${suffix}.`;
};

// Lowercase words joined by hyphens: letters and digits of any script, Latin
// accents dropped, nothing a file system or a share target would trip on.
export const slugify = (text: string, max = SLUG_MAX) => {
  const words = text
    .replace(REDACTED_NAME, " ")
    .replace(/https?:\/\/\S+/g, " ")
    .normalize("NFKD")
    // Accents come off Latin letters only; other scripts need their marks.
    .replace(/(\p{Script=Latin})\p{M}+/gu, "$1")
    .normalize("NFC")
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean);
  let slug = "";
  for (const word of words) {
    const next = slug ? `${slug}-${word}` : word;
    if (next.length > max) {
      return slug || word.slice(0, max);
    }
    slug = next;
  }
  return slug;
};

// "elonmusk-rockets-are-hard-threadshot.png". Never empty, never too long.
export const exportFileName = (slug: string, extension: string) => {
  const safe = slugify(slug);
  return `${safe ? `${safe}-` : ""}${FILE_SUFFIX}.${extension}`;
};

const xBodyHtml = (post: XPost, options: AltOptions, isMain: boolean) => {
  if (isMain && options.postBody === "off") {
    return "";
  }
  if (isMain && options.postBody === "snippet" && options.bodySnippet) {
    return options.bodySnippet;
  }
  return xPostHtml(post, options);
};

const xText = (html: string, options: AltOptions) =>
  htmlToText(
    applyCensoring(sanitizeHtml(html), {
      usernames: false,
      subreddits: false,
      handles: options.isCensorUsernames,
      style: "box",
    }),
  );

const xWho = (post: XPost, options: AltOptions) =>
  options.isCensorUsernames
    ? "a redacted account"
    : `${post.author.name} (@${post.author.handle})`;

// Bluesky and Mastodon posts are drawn on the same card, so they read the same way.
export const xAltText = (
  post: XPost,
  replies: XPost[],
  options: AltOptions,
  site: "x" | "bsky" | "mastodon" = "x",
): AltResult => {
  const sentences: string[] = [];
  const parent = options.showParentPost ? post.parent : undefined;
  const on = `on ${PLATFORM_NAMES[site]}`;

  if (parent) {
    const parentMedia = mediaWords(xMedia(parent.media, options.hiddenMedia));
    sentences.push(
      withWords(
        capitalize(`${xWho(parent, options)} posted ${parentMedia ? `${parentMedia} ` : ""}${on}`),
        xText(xBodyHtml(parent, options, false), options),
        SIDE_TEXT_MAX,
      ),
    );
  }

  const media = xMedia(post.media, options.hiddenMedia);
  const shown = mediaWords(media);
  const card = !post.media.length ? post.card : undefined;
  const attached = shown || (card ? `a link to ${card.domain}` : post.poll ? "a poll" : "");
  const who = xWho(post, options);
  let lead: string;
  if (parent) {
    lead = `${who} replied${attached ? ` with ${attached}` : ""}`;
  } else if (post.replyingTo) {
    const to = options.isCensorUsernames ? "a redacted account" : `@${post.replyingTo}`;
    lead = `${who} replied to ${to} ${on}${attached ? ` with ${attached}` : ""}`;
  } else {
    lead = `${who} posted ${attached ? `${attached} ` : ""}${on}`;
  }
  const text = xText(xBodyHtml(post, options, true), options);
  sentences.push(withWords(capitalize(lead), text, MAIN_TEXT_MAX));
  sentences.push(...mediaAlts(media, SIDE_TEXT_MAX));
  if (card && !shown) {
    sentences.push(`The link preview reads ${said(card.title, SIDE_TEXT_MAX)}`);
  }
  if (post.poll) {
    sentences.push(pollSummary(post.poll, "vote"));
  }

  if (options.showQuotedPost && post.quoted) {
    const quotedMedia = xMedia(post.quoted.media, options.hiddenMedia);
    const quotedShown = mediaWords(quotedMedia);
    const quotedCard = !post.quoted.media.length ? post.quoted.card : undefined;
    const quotedDomain = quotedCard?.domain.trim();
    const quotedAttached =
      quotedShown ||
      (quotedCard ? (quotedDomain ? `a link to ${quotedDomain}` : "a link") : "");
    sentences.push(
      withWords(
        `It quotes ${xWho(post.quoted, options)}${quotedAttached ? `, who posted ${quotedAttached}` : ""}`,
        xText(xBodyHtml(post.quoted, options, false), options),
        SIDE_TEXT_MAX,
      ),
    );
    sentences.push(...mediaAlts(quotedMedia, SIDE_TEXT_MAX));
    if (post.quoted.poll) {
      sentences.push(pollSummary(post.quoted.poll, "vote", "Quoted poll"));
    }

    if (quotedCard && !quotedShown && quotedCard.title.trim()) {
      sentences.push(`The link preview reads ${said(quotedCard.title, SIDE_TEXT_MAX)}`);
    }
  }

  if (options.showCommunityNote && post.communityNote) {
    sentences.push(
      withWords("A Community Note adds", xText(post.communityNote, options), SIDE_TEXT_MAX),
    );
  }

  for (const reply of replies) {
    sentences.push(
      withWords(
        capitalize(`${xWho(reply, options)} replied`),
        xText(xBodyHtml(reply, options, false), options),
        SIDE_TEXT_MAX,
      ),
    );
  }

  const quotedText = options.showQuotedPost && post.quoted
    ? xText(xBodyHtml(post.quoted, options, false), options)
    : "";
  // Leading mentions on a reply say nothing about the post.
  const words = (text || quotedText).replace(/@[\w.-]+/g, " ");
  // A Mastodon handle's server would fill the file name.
  const author = options.isCensorUsernames ? "" : post.author.handle.split("@")[0];
  return { text: fit(sentences), slug: slugify(`${author} ${words}`) };
};

const redditText = (html: string, options: AltOptions) =>
  htmlToText(
    applyCensoring(sanitizeHtml(html), {
      usernames: options.isCensorUsernames,
      subreddits: options.isCensorSubreddits,
      style: "box",
    }),
  );

// The pictures and videos the editor lists for the post, keyed as it keys them.
export interface MediaItem {
  key: string;
  isVideo?: boolean;
  isGif?: boolean;
  duration?: number;
}

const listedMedia = (media: MediaItem[], hidden: string[]): MediaDetail[] =>
  media
    .filter((item) => !hidden.includes(item.key))
    .map((item) => ({
      kind: item.isGif ? "gif" : item.isVideo ? "video" : "photo",
      seconds: item.duration,
    }));

export const redditAltText = (
  submission: RedditSubmission,
  comments: RedditComment[],
  media: MediaItem[],
  options: AltOptions,
): AltResult => {
  const sentences: string[] = [];
  const community =
    submission.subreddit_name_prefixed ?? `r/${submission.subreddit}`;
  // A post on a profile sits in "u/name", which is a username too.
  const isProfile = /^u\//i.test(community);
  const isPlaceRedacted =
    options.isCensorSubreddits || (isProfile && options.isCensorUsernames);
  const place = isProfile
    ? "their profile"
    : isPlaceRedacted
      ? "a redacted community"
      : community;
  const who = options.isCensorUsernames
    ? "a redacted user"
    : `u/${submission.author}`;
  const shown = mediaWords(listedMedia(media, options.hiddenMedia));
  const isLink = submission.linkType === "external" && submission.domain;
  const attached = shown || (isLink ? `a link to ${submission.domain}` : "");
  const title = redditText(escapeHtml(submission.title), options);
  sentences.push(
    withWords(
      capitalize(`${who} posted ${attached ? `${attached} ` : ""}to ${place} on Reddit`),
      title,
      SIDE_TEXT_MAX,
    ),
  );

  const bodyHtml =
    options.postBody === "off"
      ? ""
      : (options.postBody === "snippet" && options.bodySnippet) ||
        submission.selftext_html ||
        "";
  const body = bodyHtml ? redditText(bodyHtml, options) : "";
  if (body) {
    sentences.push(withWords("The post reads", body, MAIN_TEXT_MAX));
  }

  for (const comment of comments) {
    const commenter = options.isCensorUsernames
      ? "a redacted user"
      : `u/${comment.author}`;
    sentences.push(
      withWords(
        capitalize(`${commenter} commented`),
        redditText(comment.body_html, options),
        SIDE_TEXT_MAX,
      ),
    );
  }

  const slugText = [isPlaceRedacted ? "" : submission.subreddit, title].join(
    " ",
  );
  return { text: fit(sentences), slug: slugify(slugText) };
};

const hnText = (text: string, options: AltOptions, plain = false) =>
  htmlToText(
    applyCensoring(plain ? escapeHtml(text) : sanitizeHtml(text), {
      usernames: options.isCensorUsernames,
      subreddits: false,
      handles: options.isCensorUsernames,
      style: "box",
    }),
  );

const hnSiteOf = (url: string | undefined) => {
  try {
    return url ? new URL(url).hostname.replace(/^www\./, "") : "";
  } catch {
    return "";
  }
};

export const hnAltText = (
  story: HnStory,
  comments: HnComment[],
  options: AltOptions,
): AltResult => {
  const sentences: string[] = [];
  const site = hnSiteOf(story.url);
  const who = !story.by
    ? "someone"
    : options.isCensorUsernames
      ? "a redacted user"
      : story.by;
  const lead =
    story.type === "job"
      ? "A job post on Hacker News"
      : story.type === "poll"
        ? `${capitalize(who)} posted a poll on Hacker News`
        : `${capitalize(who)} posted ${site ? `a link to ${site} ` : ""}on Hacker News`;
  const title = hnText(story.title, options, true);
  sentences.push(withWords(lead, title, SIDE_TEXT_MAX));

  const bodyHtml =
    options.postBody === "off"
      ? ""
      : (options.postBody === "snippet" && options.bodySnippet) ||
        story.html ||
        "";
  const body = bodyHtml ? hnText(bodyHtml, options) : "";
  if (body) {
    sentences.push(withWords("The post reads", body, MAIN_TEXT_MAX));
  }
  if (story.poll) {
    sentences.push(pollSummary(story.poll, "point"));
  }

  for (const comment of comments) {
    const text = hnText(comment.html, options);
    // A deleted comment kept for its replies has nothing to read.
    if (!text) {
      continue;
    }
    const commenter = !comment.by
      ? "a deleted account"
      : options.isCensorUsernames
        ? "a redacted user"
        : comment.by;
    sentences.push(withWords(capitalize(`${commenter} commented`), text, SIDE_TEXT_MAX));
  }

  return { text: fit(sentences), slug: slugify(title) };
};

// Whole sentences while they fit; the last one is clipped if it would not.
const fit = (sentences: string[]) => {
  let text = "";
  for (const sentence of sentences) {
    const next = text ? `${text} ${sentence}` : sentence;
    if (next.length > ALT_TEXT_MAX) {
      const room = ALT_TEXT_MAX - text.length - 1;
      return room > 40 ? `${text} ${clip(sentence, room)}` : text;
    }
    text = next;
  }
  return text;
};

import { applyCensoring } from "../functions/util/censorText.ts";
import type { HnComment, HnStory } from "../types/hn";
import type { RedditComment, RedditSubmission } from "../types/reddit";
import type { XMedia, XPost } from "../types/x";

// Alt text for an export, and a file name made from the same words. Both are
// built from the post and the editor's choices, so what is redacted or left
// out of the picture is left out of them too.

// Most apps cap alt text near here (X at 1,000 characters).
export const ALT_TEXT_MAX = 1000;
const MAIN_TEXT_MAX = 420;
const SIDE_TEXT_MAX = 160;
const SLUG_MAX = 60;
export const FILE_SUFFIX = "threadshot";
const REDACTED = "[redacted]";
// The marker with whatever prefix it kept, so "r/" or "@" don't end up alone.
const REDACTED_NAME = /(?:\b[ru]\/|@)?\[redacted\]/gi;

export interface AltOptions {
  isCensorUsernames: boolean;
  isCensorSubreddits: boolean;
  postBody: "full" | "snippet" | "off";
  bodySnippet: string | null;
  showFullText: boolean;
  showParentPost: boolean;
  showCommunityNote: boolean;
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

const quote = (text: string, max: number) => `“${clip(text, max)}”`;

const plural = (count: number, one: string, many = `${one}s`) =>
  `${count === 1 ? "a" : count} ${count === 1 ? one : many}`;

const listed = (parts: string[]) =>
  parts.length < 2
    ? parts.join("")
    : `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}`;

export interface MediaCount {
  photos: number;
  videos: number;
  gifs: number;
}

export const mediaPhrase = ({ photos, videos, gifs }: MediaCount) => {
  const parts = [
    photos && plural(photos, "photo"),
    videos && plural(videos, "video"),
    gifs && plural(gifs, "GIF"),
  ].filter((part): part is string => Boolean(part));
  return parts.length ? `Shows ${listed(parts)}.` : "";
};

const countXMedia = (media: XMedia[], hidden: string[]): MediaCount => {
  const shown = media.filter((item) => !hidden.includes(item.url));
  return {
    photos: shown.filter((item) => item.type === "photo").length,
    videos: shown.filter((item) => item.type === "video").length,
    gifs: shown.filter((item) => item.type === "gif").length,
  };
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
  return (options.showFullText && post.fullHtml) || post.html;
};

const xText = (html: string, options: AltOptions) =>
  htmlToText(
    applyCensoring(html, {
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

const xShort = (post: XPost, options: AltOptions) =>
  options.isCensorUsernames ? "a redacted account" : `@${post.author.handle}`;

const SITE_NAMES = { x: "X", bsky: "Bluesky", mastodon: "Mastodon" };

// The authors' own descriptions of the pictures still shown.
const mediaDescriptions = (media: XMedia[], hidden: string[]) =>
  media
    .filter((item) => !hidden.includes(item.url) && item.alt?.trim())
    .map((item) => quote(item.alt?.trim() ?? "", SIDE_TEXT_MAX));

// Bluesky and Mastodon posts are drawn on the same card, so they read the same way.
export const xAltText = (
  post: XPost,
  replies: XPost[],
  options: AltOptions,
  site: "x" | "bsky" | "mastodon" = "x",
): AltResult => {
  const sentences: string[] = [];

  const ancestors: XPost[] = [];
  for (
    let above = options.showParentPost ? post.parent : undefined;
    above;
    above = above.parent
  ) {
    ancestors.unshift(above);
  }
  const parent = ancestors.at(-1);

  const text = xText(xBodyHtml(post, options, true), options);
  sentences.push(
    `Screenshot of a post on ${SITE_NAMES[site]} by ${xWho(post, options)}${text ? `: ${quote(text, MAIN_TEXT_MAX)}` : ""}.`,
  );
  const media = mediaPhrase(countXMedia(post.media, options.hiddenMedia));
  if (media) {
    sentences.push(media);
    const descriptions = mediaDescriptions(post.media, options.hiddenMedia);
    if (descriptions.length) {
      sentences.push(`Described by the author: ${descriptions.join("; ")}.`);
    }
  } else if (!post.media.length && post.card) {
    sentences.push(
      `Link preview: ${quote(post.card.title, SIDE_TEXT_MAX)} from ${post.card.domain}.`,
    );
  }

  if (parent) {
    const parentText = xText(xBodyHtml(parent, options, false), options);
    sentences.push(
      `Above it is the post it replies to, by ${xShort(parent, options)}${parentText ? `: ${quote(parentText, SIDE_TEXT_MAX)}` : ""}.`,
    );
  } else if (post.replyingTo) {
    sentences.push(
      `It replies to ${options.isCensorUsernames ? "a redacted account" : `@${post.replyingTo}`}.`,
    );
  }

  if (post.quoted) {
    const quoted = xText(xBodyHtml(post.quoted, options, false), options);
    const quotedMedia = mediaPhrase(
      countXMedia(post.quoted.media, options.hiddenMedia),
    );
    sentences.push(
      `Quoting ${xShort(post.quoted, options)}${quoted ? `: ${quote(quoted, SIDE_TEXT_MAX)}` : ""}.`,
    );
    if (quotedMedia) {
      sentences.push(
        `The quoted post ${quotedMedia.charAt(0).toLowerCase()}${quotedMedia.slice(1)}`,
      );
    }
  }

  if (options.showCommunityNote && post.communityNote) {
    const note = xText(post.communityNote, options);
    sentences.push(
      `Community note${note ? `: ${quote(note, SIDE_TEXT_MAX)}` : " attached"}.`,
    );
  }

  if (replies.length) {
    const lines = replies.map((reply) => {
      const replyText = xText(xBodyHtml(reply, options, false), options);
      return `${xShort(reply, options)}${replyText ? `: ${quote(replyText, SIDE_TEXT_MAX)}` : ""}`;
    });
    sentences.push(`Replies below: ${lines.join("; ")}.`);
  }

  const quotedText = post.quoted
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
    applyCensoring(html, {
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
}

export const countMedia = (
  media: MediaItem[],
  hidden: string[],
): MediaCount => {
  const shown = media.filter((item) => !hidden.includes(item.key));
  return {
    photos: shown.filter((item) => !item.isVideo && !item.isGif).length,
    videos: shown.filter((item) => item.isVideo && !item.isGif).length,
    gifs: shown.filter((item) => item.isGif).length,
  };
};

const escapeHtml = (text: string) =>
  text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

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
  const place = isPlaceRedacted
    ? isProfile
      ? "a redacted profile"
      : "a redacted community"
    : community;
  const who = options.isCensorUsernames
    ? "a redacted user"
    : `u/${submission.author}`;
  const title = redditText(escapeHtml(submission.title), options);
  sentences.push(
    `Screenshot of a Reddit post in ${place} by ${who}, titled ${quote(title, SIDE_TEXT_MAX)}.`,
  );

  const bodyHtml =
    options.postBody === "off"
      ? ""
      : (options.postBody === "snippet" && options.bodySnippet) ||
        submission.selftext_html ||
        "";
  const body = bodyHtml ? redditText(bodyHtml, options) : "";
  if (body) {
    sentences.push(`The post reads: ${quote(body, MAIN_TEXT_MAX)}.`);
  }

  const shown = mediaPhrase(countMedia(media, options.hiddenMedia));
  if (shown) {
    sentences.push(shown);
  } else if (submission.linkType === "external" && submission.domain) {
    sentences.push(`Links to ${submission.domain}.`);
  }

  if (comments.length) {
    const lines = comments.map((comment) => {
      const commenter = options.isCensorUsernames
        ? "a redacted user"
        : `u/${comment.author}`;
      const text = redditText(comment.body_html, options);
      return `${commenter}${text ? `: ${quote(text, SIDE_TEXT_MAX)}` : ""}`;
    });
    sentences.push(`Comments below: ${lines.join("; ")}.`);
  }

  const slugText = [isPlaceRedacted ? "" : submission.subreddit, title].join(
    " ",
  );
  return { text: fit(sentences), slug: slugify(slugText) };
};

const hnText = (html: string, options: AltOptions) =>
  htmlToText(
    applyCensoring(html, {
      usernames: options.isCensorUsernames,
      subreddits: false,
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
  const kind =
    story.type === "job"
      ? "job post"
      : story.type === "poll"
        ? "poll"
        : "story";
  const who = !story.by
    ? ""
    : options.isCensorUsernames
      ? " by a redacted user"
      : ` by ${story.by}`;
  sentences.push(
    `Screenshot of a Hacker News ${kind}${who}, titled ${quote(story.title, SIDE_TEXT_MAX)}.`,
  );

  const bodyHtml =
    options.postBody === "off"
      ? ""
      : (options.postBody === "snippet" && options.bodySnippet) ||
        story.html ||
        "";
  const body = bodyHtml ? hnText(bodyHtml, options) : "";
  if (body) {
    sentences.push(`The post reads: ${quote(body, MAIN_TEXT_MAX)}.`);
  }
  const site = hnSiteOf(story.url);
  if (site) {
    sentences.push(`Links to ${site}.`);
  }

  if (comments.length) {
    const lines = comments.map((comment) => {
      const commenter = !comment.by
        ? "a deleted comment"
        : options.isCensorUsernames
          ? "a redacted user"
          : comment.by;
      const text = hnText(comment.html, options);
      return `${commenter}${text ? `: ${quote(text, SIDE_TEXT_MAX)}` : ""}`;
    });
    sentences.push(`Comments below: ${lines.join("; ")}.`);
  }

  return { text: fit(sentences), slug: slugify(story.title) };
};

// Whole sentences while they fit; the last one is clipped if it would not.
const fit = (sentences: string[]) => {
  let text = "";
  // A quote that ends its own sentence needs no second full stop.
  for (const sentence of sentences.map((line) =>
    line.replace(/([.!?…]”)\.$/, "$1"),
  )) {
    const next = text ? `${text} ${sentence}` : sentence;
    if (next.length > ALT_TEXT_MAX) {
      const room = ALT_TEXT_MAX - text.length - 1;
      return room > 40 ? `${text} ${clip(sentence, room)}` : text;
    }
    text = next;
  }
  return text;
};

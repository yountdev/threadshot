import type { XPost } from "../types/x";

export interface XTextOptions {
  showFullText: boolean;
  showTranslation?: boolean;
  // X's translations, as HTML, by post id.
  translations?: ReadonlyMap<string, string>;
}

// The text a post shows on the card and in its alt text. X translates a long
// post's whole text, so its translation is shown whole either way.
export const xPostHtml = (post: XPost, options: XTextOptions) =>
  (options.showTranslation && options.translations?.get(post.id)) ||
  (options.showFullText && post.fullHtml) ||
  post.html;

// "en" from "en-US": X translates into a language, not a region, except for
// Chinese, where the script matters.
export const translateTarget = (languages: readonly string[] = []) => {
  const [first = "en"] = languages;
  const [base, region = ""] = first.toLowerCase().split("-");
  if (base === "zh") {
    return ["tw", "hk", "mo", "hant"].includes(region) ? "zh-tw" : "zh-cn";
  }
  return /^[a-z]{2,3}$/.test(base) ? base : "en";
};

// X still uses some old codes, where browsers use the new ones.
const OLD_CODES: Record<string, string> = { in: "id", iw: "he", ji: "yi", fil: "tl", nb: "no", nn: "no" };
const baseLanguage = (code: string) => {
  const base = code.split("-")[0];
  return OLD_CODES[base] ?? base;
};

// X marks posts with no words to translate with "und", "zxx" or a "q" code
// (only hashtags, only links, only media).
const PLACEHOLDER_LANGS = new Set(["und", "zxx", "art"]);

export const normalizeLang = (code: string | undefined): string | undefined => {
  const lang = code?.trim().toLowerCase();
  if (!lang || !/^[a-z]{2,3}(-[a-z0-9]+)*$/.test(lang) || lang.startsWith("q")) {
    return undefined;
  }
  if (PLACEHOLDER_LANGS.has(lang)) {
    return undefined;
  }
  const [base, ...rest] = lang.split("-");
  const normalizedBase = OLD_CODES[base] ?? base;
  return [normalizedBase, ...rest].join("-");
};

export const needsTranslation = (post: XPost, target: string) => {
  const lang = normalizeLang(post.lang);
  if (!lang) {
    return false;
  }
  return baseLanguage(lang) !== baseLanguage(target);
};

export const xPostLang = (
  post: XPost,
  options: Pick<XTextOptions, "showTranslation" | "translations"> & {
    translationTarget?: string;
  }
): string | undefined => {
  if (options.showTranslation && options.translations?.has(post.id)) {
    return normalizeLang(options.translationTarget);
  }
  return normalizeLang(post.lang);
};

// "Japanese" for "ja", in the reader's language.
export const languageName = (code: string, inLanguage: string) => {
  try {
    return new Intl.DisplayNames([inLanguage], { type: "language" }).of(code) ?? code;
  } catch {
    return code;
  }
};

// The main post, the posts above it, their quotes and the replies shown.
export const allXPosts = (post: XPost | undefined, replies: XPost[] = [], showParents = true) => {
  const posts: XPost[] = [];
  for (let at = post; at; at = showParents ? at.parent : undefined) {
    posts.push(at);
    if (at.quoted) {
      posts.push(at.quoted);
    }
  }
  return [...posts, ...replies];
};

// "Translated from Japanese", under a post that shows X's translation, as on X.
export const translatedNote = (
  post: XPost,
  options: XTextOptions & {
    translatedFrom?: ReadonlyMap<string, string>;
    showTranslatedNote?: boolean;
  }
) => {
  if (
    !options.showTranslation ||
    options.showTranslatedNote === false ||
    !options.translations?.has(post.id)
  ) {
    return "";
  }
  const from = options.translatedFrom?.get(post.id) || post.lang;
  return from ? `Translated from ${languageName(from, "en")}` : "Translated";
};

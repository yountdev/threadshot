import type { XPost } from "../types/x";

export interface XTextOptions {
  showFullText: boolean;
  showTranslation?: boolean;
  // X's translations, as HTML, by post id.
  translations?: ReadonlyMap<string, string>;
}

// The text a post shows on the card and in its alt text.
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

// X marks posts with no words to translate with "und", "zxx" or a "q" code
// (only hashtags, only links, only media).
export const needsTranslation = (post: XPost, target: string) => {
  const lang = post.lang?.toLowerCase();
  if (!lang || !/^[a-z]{2,3}(-[a-z]+)?$/.test(lang) || lang.startsWith("q")) {
    return false;
  }
  if (["und", "zxx", "art"].includes(lang)) {
    return false;
  }
  return lang.split("-")[0] !== target.split("-")[0];
};

// "Japanese" for "ja", in the reader's language.
export const languageName = (code: string, inLanguage: string) => {
  try {
    return new Intl.DisplayNames([inLanguage], { type: "language" }).of(code) ?? code;
  } catch {
    return code;
  }
};

// The main post, the posts above it, their quotes and the replies: every post
// the card can show.
export const allXPosts = (post: XPost | undefined, replies: XPost[] = []) => {
  const posts: XPost[] = [];
  for (let at = post; at; at = at.parent) {
    posts.push(at);
    if (at.quoted) {
      posts.push(at.quoted);
    }
  }
  return [...posts, ...replies];
};

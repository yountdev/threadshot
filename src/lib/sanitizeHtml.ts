import DOMPurify from "dompurify";

// Comment and post HTML is rendered with {@html}, and a thread can arrive in a
// link that anyone could craft, so only what reddit's markdown produces is kept.
// Classes go too: this site's own utility classes could dress up fake page UI.
export const ALLOWED_TAGS = [
  "a",
  "blockquote",
  "br",
  "code",
  "del",
  "div",
  "em",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "hr",
  "li",
  "ol",
  "p",
  "pre",
  "span",
  "strong",
  "sub",
  "sup",
  "table",
  "tbody",
  "td",
  "th",
  "thead",
  "tr",
  "ul",
];

declare const SANITIZED_HTML: unique symbol;
export type SanitizedHtml = string & { readonly [SANITIZED_HTML]: true };

const MAX_CACHE_ENTRIES = 500;
const cache = new Map<string, SanitizedHtml>();

type SanitizerFn = (html: string) => string;

// Fallback only for non-DOM environments (such as Node unit tests for altText.ts).
// Fails closed to plain text so no tags, attributes, or raw angle brackets survive.
// In the browser, DOMPurify.isSupported is always true.
const stripForNonDom = (html: string): string =>
  html
    .replace(/<(script|style|iframe|object|embed)\b[^>]*>[\s\S]*?(?:<\/\1\s*>|$)/gi, "")
    .replace(/<br\s*\/?>|<\/(?:p|div|li|h\d|blockquote|pre|tr)\s*>/gi, "\n")
    .replace(/<(?:\/?[a-z]|!|\?)[^>]*>/gi, "")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");

const defaultSanitizer: SanitizerFn = (html) =>
  typeof DOMPurify.sanitize === "function"
    ? DOMPurify.sanitize(html, {
        ALLOWED_TAGS,
        ALLOWED_ATTR: [],
        ALLOW_DATA_ATTR: false,
      })
    : stripForNonDom(html);

let activeSanitizer: SanitizerFn = defaultSanitizer;

export const clearSanitizeCache = () => {
  cache.clear();
};

export const setSanitizerForTest = (fn: SanitizerFn | null) => {
  activeSanitizer = fn ?? defaultSanitizer;
  cache.clear();
};

// Runs DOMPurify.sanitize at most once per unique HTML input, bounded so
// thread reloads cannot grow memory without limit.
export const sanitizeHtml = (html: string): SanitizedHtml => {
  if (!html) {
    return "" as SanitizedHtml;
  }
  const cached = cache.get(html);
  if (cached !== undefined) {
    cache.delete(html);
    cache.set(html, cached);
    return cached;
  }
  const clean = activeSanitizer(html) as SanitizedHtml;
  if (cache.size >= MAX_CACHE_ENTRIES) {
    const oldest = cache.keys().next().value;
    if (oldest !== undefined) {
      cache.delete(oldest);
    }
  }
  cache.set(html, clean);
  return clean;
};

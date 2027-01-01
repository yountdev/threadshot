import type { Context, Options } from "modern-screenshot";

import { canvasSafeScale } from "./exportFile.ts";

export type UnicodeRange = [start: number, end: number];
export type UsedFonts = Map<string, Map<string, Set<number>>>;

export interface CaptureCallOptions {
  scale: number;
  backgroundColor?: string | null;
  onClone?: (cloned: HTMLElement) => void;
  fontCssText?: string;
}

export interface CaptureSession {
  toBlob: (node: HTMLElement, options: CaptureCallOptions) => Promise<Blob>;
  toCanvas: (node: HTMLElement, options: CaptureCallOptions) => Promise<HTMLCanvasElement>;
}

export interface CaptureDriver {
  createContext: typeof import("modern-screenshot").createContext;
  destroyContext: typeof import("modern-screenshot").destroyContext;
  domToBlob: typeof import("modern-screenshot").domToBlob;
  domToCanvas: typeof import("modern-screenshot").domToCanvas;
}


const SKIPPED_TAGS = new Set(["SCRIPT", "STYLE", "NOSCRIPT", "TEMPLATE"]);
const CSS_URL_RE = /url\(\s*(['"]?)([^'")]+)\1\s*\)/g;
const DATA_URL_RE = /^data:/i;

const isFontFaceRule = (rule: CSSRule): rule is CSSFontFaceRule =>
  "style" in rule &&
  !("selectorText" in rule) &&
  !("cssRules" in rule) &&
  rule.cssText.trimStart().toLowerCase().startsWith("@font-face");

const fontDataUrlCache = new Map<string, Promise<string>>();

export const clearFontCache = () => {
  fontDataUrlCache.clear();
};

const splitFontFamily = (fontFamily: string | null | undefined): string[] =>
  (fontFamily ?? "")
    .split(",")
    .map((entry) => entry.trim().replace(/^['"]|['"]$/g, "").toLowerCase())
    .filter(Boolean);

const normalizeFontStyle = (fontStyle: string | null | undefined): string => {
  const normalized = (fontStyle ?? "").trim().toLowerCase();
  if (normalized === "italic") {
    return "italic";
  }
  if (normalized.startsWith("oblique")) {
    return "oblique";
  }
  return "normal";
};

const fontStyleMatches = (ruleStyle: string, usedStyles: Set<string>): boolean => {
  const normalized = ruleStyle.trim().toLowerCase() || "normal";
  if (normalized === "normal") {
    return usedStyles.has("normal");
  }
  if (normalized === "italic") {
    return usedStyles.has("italic") || usedStyles.has("oblique");
  }
  if (normalized.startsWith("oblique")) {
    if (usedStyles.has("italic") || usedStyles.has("oblique")) {
      return true;
    }
    const angles = normalized.match(/-?\d+(?:\.\d+)?/g)?.map(Number) ?? [];
    if (angles.length === 2 && Math.min(angles[0], angles[1]) <= 0 && Math.max(angles[0], angles[1]) >= 0) {
      return usedStyles.has("normal");
    }
    return false;
  }
  return usedStyles.has(normalized);
};

export const parseUnicodeRange = (rangeText: string | null | undefined): UnicodeRange[] => {
  if (!rangeText) {
    return [];
  }
  const ranges: UnicodeRange[] = [];
  for (const rawToken of rangeText.split(",")) {
    const token = rawToken.trim();
    if (!token) {
      continue;
    }
    const wildcard = /^u\+([0-9a-f?]+)$/i.exec(token);
    if (wildcard && wildcard[1].includes("?")) {
      const start = Number.parseInt(wildcard[1].replace(/\?/g, "0"), 16);
      const end = Number.parseInt(wildcard[1].replace(/\?/g, "f"), 16);
      if (Number.isFinite(start) && Number.isFinite(end) && start <= end) {
        ranges.push([start, end]);
      }
      continue;
    }
    const pair = /^u\+([0-9a-f]+)(?:\s*-\s*(?:u\+)?([0-9a-f]+))?$/i.exec(token);
    if (!pair) {
      continue;
    }
    const start = Number.parseInt(pair[1], 16);
    const end = pair[2] ? Number.parseInt(pair[2], 16) : start;
    if (Number.isFinite(start) && Number.isFinite(end) && start <= end) {
      ranges.push([start, end]);
    }
  }
  return ranges;
};

const codepointInRanges = (codepoint: number, ranges: UnicodeRange[]): boolean => {
  for (const [start, end] of ranges) {
    if (codepoint >= start && codepoint <= end) {
      return true;
    }
  }
  return false;
};

const rangesEqual = (left: UnicodeRange[], right: UnicodeRange[]): boolean =>
  left.length === right.length &&
  left.every(([start, end], index) => right[index][0] === start && right[index][1] === end);

const applyTextTransform = (text: string, transform: string): string => {
  if (transform === "uppercase") {
    return text.toUpperCase();
  }
  if (transform === "lowercase") {
    return text.toLowerCase();
  }
  if (transform === "capitalize") {
    return text.replace(/(^|\s)(\S)/g, (_, prefix: string, letter: string) => prefix + letter.toUpperCase());
  }
  return text;
};

export const collectUsedFonts = (root: HTMLElement): UsedFonts => {
  const used: UsedFonts = new Map();
  const ownerWindow = root.ownerDocument?.defaultView ?? globalThis;

  const recordText = (families: string[], fontStyle: string, text: string) => {
    for (const char of text) {
      if (/\s/.test(char)) {
        continue;
      }
      const codepoint = char.codePointAt(0);
      if (codepoint === undefined) {
        continue;
      }
      for (const family of families) {
        let styles = used.get(family);
        if (!styles) {
          styles = new Map();
          used.set(family, styles);
        }
        let codepoints = styles.get(fontStyle);
        if (!codepoints) {
          codepoints = new Set();
          styles.set(fontStyle, codepoints);
        }
        codepoints.add(codepoint);
      }
    }
  };

  const walk = (element: Element) => {
    if (SKIPPED_TAGS.has(element.tagName.toUpperCase())) {
      return;
    }
    const computed = ownerWindow.getComputedStyle(element);
    if (computed.display === "none") {
      return;
    }
    const families = splitFontFamily(computed.fontFamily);
    const fontStyle = normalizeFontStyle(computed.fontStyle);
    const transform = computed.textTransform;

    for (const child of Array.from(element.childNodes)) {
      if (child.nodeType === 3) {
        const raw = child.nodeValue ?? "";
        if (families.length && /\S/.test(raw)) {
          recordText(families, fontStyle, applyTextTransform(raw, transform));
        }
      } else if (child.nodeType === 1) {
        walk(child as Element);
      }
    }
  };

  walk(root);
  return used;
};

interface MatchedFontFace {
  cssText: string;
  baseUrl: string | null;
}

interface DocumentFontEntry {
  families: string[];
  style: string;
  status: string;
  ranges: UnicodeRange[];
}

const readDocumentFonts = (doc: Document | null | undefined): DocumentFontEntry[] => {
  const fontSet = doc?.fonts;
  if (!fontSet || typeof fontSet[Symbol.iterator] !== "function") {
    return [];
  }
  const entries: DocumentFontEntry[] = [];
  for (const face of fontSet) {
    entries.push({
      families: splitFontFamily(face.family),
      style: face.style || "normal",
      status: face.status,
      ranges: parseUnicodeRange(face.unicodeRange),
    });
  }
  return entries;
};

const unwrapCssRules = (rules: ArrayLike<CSSRule>, out: CSSFontFaceRule[] = []): CSSFontFaceRule[] => {
  for (let i = 0; i < rules.length; i++) {
    const rule = rules[i];
    if (isFontFaceRule(rule)) {
      out.push(rule);
    } else if ("cssRules" in rule && rule.cssRules) {
      unwrapCssRules(rule.cssRules as ArrayLike<CSSRule>, out);
    }
  }
  return out;
};

const isShadowedByLoadedFace = (
  family: string,
  ruleStyle: string,
  ruleRanges: UnicodeRange[],
  matchedCodepoints: number[],
  documentFonts: DocumentFontEntry[]
): boolean => {
  if (!documentFonts.length || !ruleRanges.length || !matchedCodepoints.length) {
    return false;
  }
  const matchingFaces = documentFonts.filter(
    (entry) =>
      entry.families.includes(family) &&
      normalizeFontStyle(entry.style) === normalizeFontStyle(ruleStyle)
  );
  if (!matchingFaces.length) {
    return false;
  }
  const sameFace = matchingFaces.find((entry) => rangesEqual(entry.ranges, ruleRanges));
  if (!sameFace || sameFace.status !== "unloaded") {
    return false;
  }
  const loadedFaces = matchingFaces.filter((entry) => entry.status === "loaded");
  if (!loadedFaces.length) {
    return false;
  }
  return matchedCodepoints.every((codepoint) =>
    loadedFaces.some((face) => !face.ranges.length || codepointInRanges(codepoint, face.ranges))
  );
};

export const matchFontFaceRules = (root: HTMLElement): MatchedFontFace[] => {
  const used = collectUsedFonts(root);
  if (!used.size) {
    return [];
  }
  const doc = root.ownerDocument ?? globalThis.document;
  if (!doc?.styleSheets) {
    return [];
  }

  const documentFonts = readDocumentFonts(doc);
  const matched: MatchedFontFace[] = [];
  const seenCss = new Set<string>();

  for (const sheet of Array.from(doc.styleSheets)) {
    let rules: ArrayLike<CSSRule>;
    try {
      rules = sheet.cssRules;
      if (!rules?.length) {
        continue;
      }
    } catch {
      // Cross-origin stylesheets throw SecurityError on cssRules access.
      continue;
    }

    const fontRules = unwrapCssRules(rules);
    for (const rule of fontRules) {
      const fontRule = rule as CSSFontFaceRule;
      const src = fontRule.style.getPropertyValue("src");
      CSS_URL_RE.lastIndex = 0;
      if (!CSS_URL_RE.test(src)) {
        continue;
      }
      const ruleFamilies = splitFontFamily(fontRule.style.getPropertyValue("font-family"));
      const ruleStyle = fontRule.style.getPropertyValue("font-style") || "normal";
      const unicodeRangeText = fontRule.style.getPropertyValue("unicode-range").trim();
      const ruleRanges = parseUnicodeRange(unicodeRangeText);

      let isNeeded = false;
      for (const family of ruleFamilies) {
        const stylesMap = used.get(family);
        if (!stylesMap) {
          continue;
        }
        const usedStyles = new Set(stylesMap.keys());
        if (!fontStyleMatches(ruleStyle, usedStyles)) {
          continue;
        }
        if (!ruleRanges.length) {
          // Safe fallback when unicode-range is omitted or empty.
          isNeeded = true;
          break;
        }
        const matchedCodepoints: number[] = [];
        for (const [usedStyle, codepoints] of stylesMap.entries()) {
          if (!fontStyleMatches(ruleStyle, new Set([usedStyle]))) {
            continue;
          }
          for (const codepoint of codepoints) {
            if (codepointInRanges(codepoint, ruleRanges)) {
              matchedCodepoints.push(codepoint);
            }
          }
        }
        if (
          matchedCodepoints.length &&
          !isShadowedByLoadedFace(family, ruleStyle, ruleRanges, matchedCodepoints, documentFonts)
        ) {
          isNeeded = true;
          break;
        }
      }

      if (isNeeded && !seenCss.has(fontRule.cssText)) {
        seenCss.add(fontRule.cssText);
        matched.push({
          cssText: fontRule.cssText,
          baseUrl: fontRule.parentStyleSheet?.href ?? sheet.href ?? doc.baseURI ?? null,
        });
      }
    }
  }

  return matched;
};

const mimeTypeForUrl = (url: string, contentType: string | null): string => {
  const clean = contentType?.split(";")[0]?.trim();
  if (clean && clean !== "application/octet-stream") {
    return clean;
  }
  const path = url.split("?")[0].split("#")[0].toLowerCase();
  if (path.endsWith(".woff2")) {
    return "font/woff2";
  }
  if (path.endsWith(".woff")) {
    return "font/woff";
  }
  if (path.endsWith(".ttf")) {
    return "font/ttf";
  }
  if (path.endsWith(".otf")) {
    return "font/otf";
  }
  return clean || "application/octet-stream";
};

const arrayBufferToBase64 = (buffer: ArrayBuffer): string => {
  const bytes = new Uint8Array(buffer);
  const chunkSize = 0x8000;
  let binary = "";
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + chunkSize));
  }
  return btoa(binary);
};

const fetchFontDataUrl = (url: string): Promise<string> => {
  const cached = fontDataUrlCache.get(url);
  if (cached) {
    return cached;
  }
  const pending = fetch(url, { cache: "force-cache" })
    .then(async (response) => {
      if (!response.ok) {
        throw new Error(`Failed to fetch font (${response.status}): ${url}`);
      }
      const mime = mimeTypeForUrl(url, response.headers.get("content-type"));
      const base64 = arrayBufferToBase64(await response.arrayBuffer());
      return `data:${mime};base64,${base64}`;
    })
    .catch((error) => {
      fontDataUrlCache.delete(url);
      throw error;
    });
  fontDataUrlCache.set(url, pending);
  return pending;
};

const resolveCssUrl = (rawUrl: string, baseUrl: string | null): string => {
  if (!baseUrl) {
    return rawUrl;
  }
  try {
    return new URL(rawUrl, baseUrl).href;
  } catch {
    return rawUrl;
  }
};

const embedFontRuleUrls = async (rule: MatchedFontFace): Promise<string> => {
  const urls: Array<{ rawUrl: string; resolvedUrl: string }> = [];
  CSS_URL_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = CSS_URL_RE.exec(rule.cssText)) !== null) {
    const rawUrl = match[2];
    if (!DATA_URL_RE.test(rawUrl)) {
      urls.push({ rawUrl, resolvedUrl: resolveCssUrl(rawUrl, rule.baseUrl) });
    }
  }
  if (!urls.length) {
    return rule.cssText;
  }
  let embedded = rule.cssText;
  const resolvedDataUrls = await Promise.all(
    urls.map(async ({ rawUrl, resolvedUrl }) => {
      try {
        return { rawUrl, dataUrl: await fetchFontDataUrl(resolvedUrl) };
      } catch {
        return { rawUrl, dataUrl: null };
      }
    })
  );
  for (const { rawUrl, dataUrl } of resolvedDataUrls) {
    if (!dataUrl) {
      continue;
    }
    const escaped = rawUrl.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    embedded = embedded.replace(
      new RegExp(`url\\(\\s*['"]?${escaped}['"]?\\s*\\)`, "g"),
      `url("${dataUrl}")`
    );
  }
  return embedded;
};

export const resolveFontCssText = async (root: HTMLElement): Promise<string> => {
  const matched = matchFontFaceRules(root);
  if (!matched.length) {
    return "";
  }
  const embedded = await Promise.all(matched.map(embedFontRuleUrls));
  return embedded.join("\n");
};

// The export lays text out slightly differently from the live page. Each
// cloned element would otherwise keep the exact height AND width it had on
// screen, so a title that wraps differently leaves a gap, and a shrink-to-fit
// header that now needs one pixel more wraps onto a second line and pushes the
// bottom out of the image. Let every cloned box size itself from its content
// instead. The card keeps its width, images keep their size, and boxes
// that must stay fixed opt out with data-keep-size, or only their width with
// data-keep-width. The size is passed in because the preview is zoomed out on
// narrow screens, which would otherwise shrink and clip the image.
export const captureOptions = (
  node: HTMLElement,
  scale: number,
  onClone?: (cloned: HTMLElement) => void,
  fontCssText?: string
): Options => {
  const width = node.offsetWidth;
  const height = node.offsetHeight;
  return {
    width,
    height,
    scale: canvasSafeScale(width, height, scale),
    backgroundColor: getComputedStyle(node).backgroundColor,
    ...(fontCssText !== undefined ? { font: fontCssText ? { cssText: fontCssText } : false } : {}),
    onCloneEachNode: (cloned) => {
      if (!(cloned instanceof HTMLElement)) {
        return;
      }
      if (!(cloned instanceof HTMLImageElement) && !cloned.hasAttribute("data-keep-size")) {
        cloned.style.height = "auto";
        if (cloned.id !== node.id && !cloned.hasAttribute("data-keep-width") && !(cloned instanceof HTMLTableElement)) {
          cloned.style.width = "auto";
        }
      }
      onClone?.(cloned);
    },
  };
};

export const withCaptureSession = async <T>(
  run: (session: CaptureSession) => Promise<T>,
  driver?: CaptureDriver
): Promise<T> => {
  const screenshot = driver ?? (await import("modern-screenshot"));
  let context: Context<HTMLElement> | null = null;

  const prepare = async (node: HTMLElement, call: CaptureCallOptions): Promise<Context<HTMLElement>> => {
    const fontCssText = call.fontCssText ?? (await resolveFontCssText(node));
    const options = captureOptions(node, call.scale, call.onClone, fontCssText);
    if (call.backgroundColor !== undefined) {
      options.backgroundColor = call.backgroundColor;
    }
    if (!context) {
      context = await screenshot.createContext(node, { ...options, autoDestruct: false });
    } else {
      context.node = node;
      context.width = options.width ?? node.offsetWidth;
      context.height = options.height ?? node.offsetHeight;
      context.scale = options.scale ?? call.scale;
      context.dpi = context.scale === 1 ? null : 96 * context.scale;
      context.backgroundColor = options.backgroundColor ?? null;
      context.font = options.font ?? {};
      context.onCloneEachNode = options.onCloneEachNode ?? null;
      context.fontFamilies.clear();
    }
    return context;
  };

  try {
    return await run({
      toBlob: async (node, call) => screenshot.domToBlob(await prepare(node, call)),
      toCanvas: async (node, call) => screenshot.domToCanvas(await prepare(node, call)),
    });
  } finally {
    if (context) {
      screenshot.destroyContext(context);
    }
  }
};

import type { SanitizedHtml } from "./sanitizeHtml.ts";

// Redaction swaps a name for text of the same length, covered by a solid box or
// a pen scribble with the "u/" or "r/" kept in front, so the mark roughly matches
// the name and the real name is never in the page. "hide" removes the name and
// its prefix altogether. Names are matched only when
// the prefix is not part of a longer word ("menu/..." is left alone), which also
// covers links such as reddit.com/u/name.
export type RedactStyle = "box" | "scribble" | "hide";

const maskName = (name: string) => "x".repeat(name.length);

const seededRandom = (start: number) => {
  let seed = start;
  return () => {
    seed = (seed * 16807) % 2147483647;
    return seed / 2147483647;
  };
};

// Letters to peek out from under a scribble. They come from the length alone, so
// nothing of the real name is in them.
const gibberish = (length: number) => {
  const random = seededRandom(length * 104729 + 7);
  return Array.from({ length }, () =>
    String.fromCharCode(97 + Math.floor(random() * 26))
  ).join("");
};

const SCRIBBLE_LEAN = 2.5;

// A pen zigzagging along the name, with gaps that let letters show through.
// Seeded by the length so a name keeps its scribble between renders.
const scribblePath = (length: number, width: number) => {
  const random = seededRandom(length * 7919 + 1);
  const points: [number, number][] = [];
  let isTop = true;
  for (let x = 0; x < width + 4; x += 3.2 + random()) {
    const y = isTop ? random() * 2 : 10 + random() * 2;
    // A right-handed pen: strokes lean right toward the top.
    points.push([x + (isTop ? SCRIBBLE_LEAN : -SCRIBBLE_LEAN), y]);
    isTop = !isTop;
  }

  // Every point pulls a curve toward it between the midpoints either side, which
  // rounds the turns the way a pen does. Starting and ending on a midpoint gives
  // the first and last strokes the same height as the rest.
  const midpoint = (index: number) =>
    points[index].map((value, axis) =>
      ((value + points[index + 1][axis]) / 2).toFixed(1)
    );
  const curves = points.slice(1, -1).map(([x, y], index) => {
    const [endX, endY] = midpoint(index + 1);
    return `Q${x.toFixed(1)} ${y.toFixed(1)} ${endX} ${endY}`;
  });
  return `M${midpoint(0).join(" ")}${curves.join("")}`;
};

export const safeRedactStyle = (style: unknown): RedactStyle =>
  style === "scribble" || style === "hide" ? style : "box";

// Masked text keeps the mark about as wide as the name it covers.
export const redactedHtml = (name: string, style: RedactStyle) => {
  const safeStyle = safeRedactStyle(style);
  const width = name.length * 6;
  const scribble =
    safeStyle === "scribble"
      ? `<svg aria-hidden="true" preserveAspectRatio="none" viewBox="0 0 ${width} 12"><path d="${scribblePath(name.length, width)}"/></svg>`
      : "";
  const text = safeStyle === "scribble" ? gibberish(name.length) : maskName(name);
  return `<span class="redacted" data-style="${safeStyle}">${text}${scribble}</span>`;
};

const MENTION = (prefix: string) =>
  new RegExp(`(?<!\\w)(\\/?${prefix}\\/)([\\w-]+)`, "gi");

// A handle: "@name" on X, "@name.bsky.social" on Bluesky, "@name" or
// "@name@server" on Mastodon, but not the middle of an email address.
const HANDLE = /(?<![\w@])(@)([\w][\w.-]*@[\w-]+(?:\.[\w-]+)+|[\w-]+(?:\.[a-z\d-]+)+|\w{1,30})/gi;

const TAG = /(<(?:[^<>"']|"[^"]*"|'[^']*')*>)/;
const SVG_NS = "http://www.w3.org/2000/svg";

const redactedElement = (name: string, style: Exclude<RedactStyle, "hide">) => {
  const span = document.createElement("span");
  span.className = "redacted";
  span.dataset.style = style;
  span.textContent = style === "scribble" ? gibberish(name.length) : maskName(name);
  if (style === "scribble") {
    const width = name.length * 6;
    const svg = document.createElementNS(SVG_NS, "svg");
    svg.setAttribute("aria-hidden", "true");
    svg.setAttribute("preserveAspectRatio", "none");
    svg.setAttribute("viewBox", `0 0 ${width} 12`);
    const path = document.createElementNS(SVG_NS, "path");
    path.setAttribute("d", scribblePath(name.length, width));
    svg.append(path);
    span.append(svg);
  }
  return span;
};

const censorTextNode = (node: Text, mention: RegExp, style: RedactStyle) => {
  const text = node.data;
  if (!text) {
    return;
  }
  const matches = [...text.matchAll(new RegExp(mention.source, mention.flags))];
  if (matches.length === 0) {
    return;
  }
  const fragment = document.createDocumentFragment();
  let at = 0;
  for (const match of matches) {
    const index = match.index ?? 0;
    if (index > at) {
      fragment.append(document.createTextNode(text.slice(at, index)));
    }
    const prefix = match[1] ?? "";
    const name = match[2] ?? "";
    if (style !== "hide") {
      if (prefix) {
        fragment.append(document.createTextNode(prefix));
      }
      fragment.append(redactedElement(name, style));
    }
    at = index + match[0].length;
  }
  if (at < text.length) {
    fragment.append(document.createTextNode(text.slice(at)));
  }
  node.replaceWith(fragment);
};

const censorDom = (html: string, patterns: RegExp[], style: RedactStyle) => {
  const template = document.createElement("template");
  template.innerHTML = html;
  template.content.normalize();
  for (const pattern of patterns) {
    const walker = document.createTreeWalker(template.content, NodeFilter.SHOW_TEXT);
    const nodes: Text[] = [];
    while (walker.nextNode()) {
      const node = walker.currentNode as Text;
      if (!node.parentElement?.closest(".redacted, svg, style, script")) {
        nodes.push(node);
      }
    }
    for (const node of nodes) {
      censorTextNode(node, pattern, style);
    }
  }
  return template.innerHTML;
};

const PROTECTED_TAGS = new Set(["style", "script", "svg"]);
const VOID_TAGS = new Set([
  "area",
  "base",
  "br",
  "col",
  "embed",
  "hr",
  "img",
  "input",
  "link",
  "meta",
  "param",
  "source",
  "track",
  "wbr",
]);
const OPEN_TAG = /^<([a-zA-Z][\w:-]*)([\s\S]*?)\/?>$/;
const CLOSE_TAG = /^<\/([a-zA-Z][\w:-]*)\s*>$/;
const ATTR = /([a-zA-Z_:][\w:.-]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;

const hasRedactedClass = (attrs: string) => {
  for (const match of attrs.matchAll(ATTR)) {
    if (match[1]?.toLowerCase() === "class") {
      const value = match[2] ?? match[3] ?? match[4] ?? "";
      if (value.split(/\s+/).includes("redacted")) {
        return true;
      }
    }
  }
  return false;
};

// Tags are left untouched so attributes cannot be broken out of, and text
// inside protected elements (style, script, svg, .redacted) is skipped to match
// the DOM walker.
const censor = (html: string, mention: RegExp, style: RedactStyle) => {
  const stack: Array<{ tag: string; isProtected: boolean }> = [];
  let protectedDepth = 0;

  return html
    .split(TAG)
    .map((part, index) => {
      if (index % 2) {
        const closeMatch = CLOSE_TAG.exec(part);
        if (closeMatch) {
          if (protectedDepth > 0) {
            const closingTag = closeMatch[1].toLowerCase();
            for (let idx = stack.length - 1; idx >= 0; idx -= 1) {
              if (stack[idx].tag === closingTag) {
                for (let pop = stack.length - 1; pop >= idx; pop -= 1) {
                  if (stack[pop].isProtected) {
                    protectedDepth -= 1;
                  }
                }
                stack.length = idx;
                break;
              }
            }
          }
          return part;
        }

        const openMatch = OPEN_TAG.exec(part);
        if (openMatch) {
          const tag = openMatch[1].toLowerCase();
          const attrs = openMatch[2] ?? "";
          const selfClosing = /\/\s*>$/.test(part) || VOID_TAGS.has(tag);
          if (!selfClosing) {
            const isProtected =
              PROTECTED_TAGS.has(tag) || hasRedactedClass(attrs);
            if (isProtected || protectedDepth > 0) {
              stack.push({ tag, isProtected });
              if (isProtected) {
                protectedDepth += 1;
              }
            }
          }
        }
        return part;
      }

      if (protectedDepth > 0) {
        return part;
      }

      return part.replace(mention, (_, prefix: string, name: string) =>
        style === "hide" ? "" : prefix + redactedHtml(name, style)
      );
    })
    .join("");
};

export const applyCensoring = (
  html: string,
  options: {
    usernames: boolean;
    subreddits: boolean;
    style: RedactStyle;
    handles?: boolean;
  }
) => {
  const patterns: RegExp[] = [];
  if (options.usernames) {
    patterns.push(MENTION("u(?:ser)?"));
  }
  if (options.handles) {
    patterns.push(HANDLE);
  }
  if (options.subreddits) {
    patterns.push(MENTION("r"));
  }
  if (patterns.length === 0) {
    return html;
  }
  const style = safeRedactStyle(options.style);
  if (typeof document !== "undefined") {
    return censorDom(html, patterns, style);
  }
  let result = html;
  for (const pattern of patterns) {
    result = censor(result, pattern, style);
  }
  return result;
};

export const censorSafeHtml = (
  html: SanitizedHtml,
  options: {
    usernames: boolean;
    subreddits: boolean;
    style: RedactStyle;
    handles?: boolean;
  }
): SanitizedHtml => applyCensoring(html, options) as SanitizedHtml;

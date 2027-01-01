import assert from "node:assert/strict";
import fs from "node:fs";
import { registerHooks } from "node:module";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

import type { Context, Options } from "modern-screenshot";

import {
  captureOptions,
  clearFontCache,
  matchFontFaceRules,
  parseUnicodeRange,
  resolveFontCssText,
  withCaptureSession,
  type CaptureDriver,
} from "../src/lib/capture.ts";

// Resolve extensionless relative TS imports and CJS browser-only deps when loading animatedExport.ts in node --test.
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "gifenc") {
      return { url: "data:text/javascript,export const applyPalette=()=>{};export const GIFEncoder=()=>{};export const quantize=()=>{};", shortCircuit: true };
    }
    if (
      (specifier.startsWith("./") || specifier.startsWith("../")) &&
      context.parentURL?.startsWith("file://") &&
      !path.extname(specifier)
    ) {
      const base = path.dirname(fileURLToPath(context.parentURL));
      const candidate = path.resolve(base, `${specifier}.ts`);
      if (fs.existsSync(candidate)) {
        return { url: pathToFileURL(candidate).href, shortCircuit: true };
      }
    }
    return nextResolve(specifier, context);
  },
});

const INTER_SUBSETS = [
  {
    name: "inter-cyrillic-ext-wght-normal",
    family: "'Inter Variable'",
    style: "normal",
    url: "/assets/inter-cyrillic-ext-wght-normal.woff2",
    range: "U+0460-052F,U+1C80-1C8A,U+20B4,U+2DE0-2DFF,U+A640-A69F,U+FE2E-FE2F",
  },
  {
    name: "inter-cyrillic-wght-normal",
    family: "'Inter Variable'",
    style: "normal",
    url: "/assets/inter-cyrillic-wght-normal.woff2",
    range: "U+0301,U+0400-045F,U+0490-0491,U+04B0-04B1,U+2116",
  },
  {
    name: "inter-greek-ext-wght-normal",
    family: "'Inter Variable'",
    style: "normal",
    url: "/assets/inter-greek-ext-wght-normal.woff2",
    range: "U+1F00-1FFF",
  },
  {
    name: "inter-greek-wght-normal",
    family: "'Inter Variable'",
    style: "normal",
    url: "/assets/inter-greek-wght-normal.woff2",
    range: "U+0370-0377,U+037A-037F,U+0384-038A,U+038C,U+038E-03A1,U+03A3-03FF",
  },
  {
    name: "inter-vietnamese-wght-normal",
    family: "'Inter Variable'",
    style: "normal",
    url: "/assets/inter-vietnamese-wght-normal.woff2",
    range:
      "U+0102-0103,U+0110-0111,U+0128-0129,U+0168-0169,U+01A0-01A1,U+01AF-01B0,U+0300-0301,U+0303-0304,U+0308-0309,U+0323,U+0329,U+1EA0-1EF9,U+20AB",
  },
  {
    name: "inter-latin-ext-wght-normal",
    family: "'Inter Variable'",
    style: "normal",
    url: "/assets/inter-latin-ext-wght-normal.woff2",
    range:
      "U+0100-02BA,U+02BD-02C5,U+02C7-02CC,U+02CE-02D7,U+02DD-02FF,U+0304,U+0308,U+0329,U+1D00-1DBF,U+1E00-1E9F,U+1EF2-1EFF,U+2020,U+20A0-20AB,U+20AD-20C0,U+2113,U+2C60-2C7F,U+A720-A7FF",
  },
  {
    name: "inter-latin-wght-normal",
    family: "'Inter Variable'",
    style: "normal",
    url: "/assets/inter-latin-wght-normal.woff2",
    range:
      "U+0000-00FF,U+0131,U+0152-0153,U+02BB-02BC,U+02C6,U+02DA,U+02DC,U+0304,U+0308,U+0329,U+2000-206F,U+20AC,U+2122,U+2191,U+2193,U+2212,U+2215,U+FEFF,U+FFFD",
  },
];

const INTER_ITALIC_SUBSETS = INTER_SUBSETS.map((subset) => ({
  ...subset,
  name: subset.name.replace("-normal", "-italic"),
  style: "italic",
  url: subset.url.replace("-normal.woff2", "-italic.woff2"),
}));

const ARCHIVO_SUBSETS = [
  {
    name: "archivo-vietnamese-wght-normal",
    family: "'Archivo Variable'",
    style: "normal",
    url: "/assets/archivo-vietnamese-wght-normal.woff2",
    range:
      "U+0102-0103,U+0110-0111,U+0128-0129,U+0168-0169,U+01A0-01A1,U+01AF-01B0,U+0300-0301,U+0303-0304,U+0308-0309,U+0323,U+0329,U+1EA0-1EF9,U+20AB",
  },
  {
    name: "archivo-latin-ext-wght-normal",
    family: "'Archivo Variable'",
    style: "normal",
    url: "/assets/archivo-latin-ext-wght-normal.woff2",
    range:
      "U+0100-02BA,U+02BD-02C5,U+02C7-02CC,U+02CE-02D7,U+02DD-02FF,U+0304,U+0308,U+0329,U+1D00-1DBF,U+1E00-1E9F,U+1EF2-1EFF,U+2020,U+20A0-20AB,U+20AD-20C0,U+2113,U+2C60-2C7F,U+A720-A7FF",
  },
  {
    name: "archivo-latin-wght-normal",
    family: "'Archivo Variable'",
    style: "normal",
    url: "/assets/archivo-latin-wght-normal.woff2",
    range:
      "U+0000-00FF,U+0131,U+0152-0153,U+02BB-02BC,U+02C6,U+02DA,U+02DC,U+0304,U+0308,U+0329,U+2000-206F,U+20AC,U+2122,U+2191,U+2193,U+2212,U+2215,U+FEFF,U+FFFD",
  },
];

const ALL_THREADSHOT_SUBSETS = [...INTER_SUBSETS, ...INTER_ITALIC_SUBSETS, ...ARCHIVO_SUBSETS];

interface MockFontRuleSpec {
  family: string;
  style?: string;
  url: string;
  range?: string;
}

interface MockFontFaceEntry {
  family: string;
  style: string;
  status: string;
  unicodeRange: string;
}

const makeFontRule = (spec: MockFontRuleSpec, parentHref: string | null) => {
  const props: Record<string, string> = {
    "font-family": spec.family,
    "font-style": spec.style ?? "normal",
    src: `url("${spec.url}") format("woff2-variations")`,
    "unicode-range": spec.range ?? "",
  };
  const rangePart = spec.range ? ` unicode-range: ${spec.range};` : "";
  const cssText = `@font-face { font-family: ${spec.family}; font-style: ${props["font-style"]}; src: ${props.src};${rangePart} }`;
  return {
    type: 5,
    cssText,
    parentStyleSheet: { href: parentHref },
    style: {
      getPropertyValue: (name: string) => props[name] ?? "",
    },
  };
};

interface MockStyle {
  fontFamily?: string;
  fontStyle?: string;
  display?: string;
  textTransform?: string;
  backgroundColor?: string;
  visibility?: string;
  background?: string;
  filter?: string;
  width?: string;
  height?: string;
}

interface MockText {
  nodeType: 3;
  nodeValue: string;
}

interface MockElement {
  nodeType: 1;
  tagName: string;
  id: string;
  offsetWidth: number;
  offsetHeight: number;
  dataset: Record<string, string>;
  style: MockStyle;
  childNodes: Array<MockElement | MockText>;
  ownerDocument: MockDocument;
  hasAttribute: (name: string) => boolean;
  matches: (selector: string) => boolean;
}

interface MockDocument {
  baseURI: string;
  styleSheets: Array<{ href: string | null; cssRules: unknown[] }>;
  fonts?: Iterable<MockFontFaceEntry>;
  defaultView: {
    getComputedStyle: (element: Element) => CSSStyleDeclaration;
  };
}

const createMockDom = (options?: {
  rules?: MockFontRuleSpec[];
  extraSheets?: Array<{ href: string | null; cssRules: unknown[] }>;
  fonts?: MockFontFaceEntry[];
}) => {
  const baseURI = "https://threadshot.app/editor";
  const rules = (options?.rules ?? ALL_THREADSHOT_SUBSETS).map((spec) => makeFontRule(spec, baseURI));
  const styleMap = new WeakMap<object, MockStyle>();
  const doc: MockDocument = {
    baseURI,
    styleSheets: [{ href: baseURI, cssRules: rules }, ...(options?.extraSheets ?? [])],
    fonts: options?.fonts,
    defaultView: {
      getComputedStyle: (element: Element) => {
        const entry = styleMap.get(element) ?? {};
        return {
          fontFamily: entry.fontFamily ?? '"Inter Variable", sans-serif',
          fontStyle: entry.fontStyle ?? "normal",
          display: entry.display ?? "block",
          textTransform: entry.textTransform ?? "none",
          backgroundColor: entry.backgroundColor ?? "rgb(255, 255, 255)",
        } as unknown as CSSStyleDeclaration;
      },
    },
  };

  const text = (value: string): MockText => ({ nodeType: 3, nodeValue: value });
  const el = (
    tagName: string,
    style: MockStyle,
    children: Array<MockElement | MockText | string> = [],
    extra?: { id?: string; width?: number; height?: number; dataset?: Record<string, string>; selector?: string }
  ): MockElement => {
    const node: MockElement = {
      nodeType: 1,
      tagName: tagName.toUpperCase(),
      id: extra?.id ?? "",
      offsetWidth: extra?.width ?? 390,
      offsetHeight: extra?.height ?? 500,
      dataset: extra?.dataset ?? {},
      style: { ...style },
      childNodes: children.map((child) => (typeof child === "string" ? text(child) : child)),
      ownerDocument: doc,
      hasAttribute: () => false,
      matches: (selector: string) => selector === extra?.selector,
    };
    styleMap.set(node, style);
    return node;
  };

  return { doc, el, text };
};

const matchedUrls = (root: MockElement): string[] =>
  matchFontFaceRules(root as unknown as HTMLElement)
    .map((rule) => /url\("([^"]+)"\)/.exec(rule.cssText)?.[1] ?? "")
    .sort();

test("parseUnicodeRange parses single codepoints, ranges, and wildcards", () => {
  assert.deepEqual(parseUnicodeRange("U+0025, U+0000-00FF, U+4??"), [
    [0x25, 0x25],
    [0x0, 0xff],
    [0x400, 0x4ff],
  ]);
  assert.deepEqual(parseUnicodeRange(""), []);
});

test("Latin-only post with watermark embeds only 2 subsets (Inter Latin normal + Archivo Latin normal)", () => {
  const { el } = createMockDom();
  const card = el("div", { fontFamily: '"Inter Variable", sans-serif' }, [
    el("p", { fontFamily: '"Inter Variable", sans-serif' }, ["Hello world! 123"]),
    el("p", { fontFamily: '"Archivo Variable", sans-serif' }, ["Threadshot.app"]),
  ]);

  assert.deepEqual(matchedUrls(card), [
    "/assets/archivo-latin-wght-normal.woff2",
    "/assets/inter-latin-wght-normal.woff2",
  ]);
});

test("Latin-only post with hidden watermark embeds only 1 subset (Inter Latin normal)", () => {
  const { el } = createMockDom();
  const card = el("div", { fontFamily: '"Inter Variable", sans-serif' }, [
    el("p", { fontFamily: '"Inter Variable", sans-serif' }, ["Hello world!"]),
    el("p", { fontFamily: '"Archivo Variable", sans-serif', display: "none" }, ["Threadshot.app"]),
  ]);

  assert.deepEqual(matchedUrls(card), ["/assets/inter-latin-wght-normal.woff2"]);
});

test("italic span includes Inter Latin italic alongside normal subsets", () => {
  const { el } = createMockDom();
  const card = el("div", { fontFamily: '"Inter Variable", sans-serif' }, [
    el("p", { fontFamily: '"Inter Variable", sans-serif' }, [
      "Normal text ",
      el("em", { fontFamily: '"Inter Variable", sans-serif', fontStyle: "italic" }, ["italic text"]),
    ]),
  ]);

  assert.deepEqual(matchedUrls(card), [
    "/assets/inter-latin-wght-italic.woff2",
    "/assets/inter-latin-wght-normal.woff2",
  ]);
});

test("Cyrillic, Greek, Vietnamese, and Latin-Ext posts match their exact required subsets", () => {
  const { el } = createMockDom();

  const cyrillic = el("div", { fontFamily: '"Inter Variable", sans-serif' }, ["Привет мир"]);
  assert.deepEqual(matchedUrls(cyrillic), ["/assets/inter-cyrillic-wght-normal.woff2"]);

  const greek = el("div", { fontFamily: '"Inter Variable", sans-serif' }, ["Καλημέρα κόσμε"]);
  assert.deepEqual(matchedUrls(greek), ["/assets/inter-greek-wght-normal.woff2"]);

  const vietnamese = el("div", { fontFamily: '"Inter Variable", sans-serif' }, ["Tiếng Việt"]);
  assert.deepEqual(matchedUrls(vietnamese), [
    "/assets/inter-latin-wght-normal.woff2",
    "/assets/inter-vietnamese-wght-normal.woff2",
  ]);

  const latinExt = el("div", { fontFamily: '"Inter Variable", sans-serif' }, ["Zażółć gęślą jaźń"]);
  assert.deepEqual(matchedUrls(latinExt), [
    "/assets/inter-latin-ext-wght-normal.woff2",
    "/assets/inter-latin-wght-normal.woff2",
  ]);
});

test("falls back safely to family-matched rules when unicode-range is omitted", () => {
  const { el } = createMockDom({
    rules: [
      { family: "'Custom Font'", style: "normal", url: "/assets/custom-regular.woff2" },
      { family: "'Custom Font'", style: "italic", url: "/assets/custom-italic.woff2" },
    ],
  });
  const card = el("div", { fontFamily: '"Custom Font", sans-serif' }, ["Hello"]);
  assert.deepEqual(matchedUrls(card), ["/assets/custom-regular.woff2"]);
});

test("skips cross-origin stylesheets that throw on cssRules access", () => {
  const crossOriginSheet = {
    href: "https://cdn.example.com/third-party.css",
    get cssRules(): unknown[] {
      throw new DOMException("Blocked cross-origin stylesheet", "SecurityError");
    },
  };
  const { el } = createMockDom({ extraSheets: [crossOriginSheet] });
  const card = el("div", { fontFamily: '"Inter Variable", sans-serif' }, ["Hello"]);

  assert.deepEqual(matchedUrls(card), ["/assets/inter-latin-wght-normal.woff2"]);
});

test("cross-checks document.fonts to skip unloaded overlapping subsets shadowed by a loaded face", () => {
  // U+0308 (combining diaeresis) appears in inter-latin, inter-latin-ext, and inter-vietnamese.
  const { el } = createMockDom({
    fonts: [
      {
        family: "Inter Variable",
        style: "normal",
        status: "loaded",
        unicodeRange: INTER_SUBSETS[6].range,
      },
      {
        family: "Inter Variable",
        style: "normal",
        status: "unloaded",
        unicodeRange: INTER_SUBSETS[5].range,
      },
      {
        family: "Inter Variable",
        style: "normal",
        status: "unloaded",
        unicodeRange: INTER_SUBSETS[4].range,
      },
    ],
  });
  const card = el("div", { fontFamily: '"Inter Variable", sans-serif' }, ["u\u0308"]);
  assert.deepEqual(matchedUrls(card), ["/assets/inter-latin-wght-normal.woff2"]);
});

test("resolveFontCssText base64-encodes matched URLs and caches them across repeated calls", async () => {
  clearFontCache();
  const originalFetch = globalThis.fetch;
  const fetched: string[] = [];

  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    fetched.push(url);
    return new Response(new Uint8Array([0x77, 0x4f, 0x46, 0x32]), {
      status: 200,
      headers: { "content-type": "font/woff2" },
    });
  }) as typeof fetch;

  try {
    const { el } = createMockDom();
    const card = el("div", { fontFamily: '"Inter Variable", sans-serif' }, [
      "Hello world",
      el("span", { fontFamily: '"Archivo Variable", sans-serif' }, ["Threadshot.app"]),
    ]);

    const first = await resolveFontCssText(card as unknown as HTMLElement);
    const second = await resolveFontCssText(card as unknown as HTMLElement);

    assert.equal(first, second);
    assert.equal(fetched.length, 2);
    assert.deepEqual(fetched.sort(), [
      "https://threadshot.app/assets/archivo-latin-wght-normal.woff2",
      "https://threadshot.app/assets/inter-latin-wght-normal.woff2",
    ]);
    assert.ok(first.includes('url("data:font/woff2;base64,d09GMg==")'));
    assert.ok(!first.includes("cyrillic"));
    assert.ok(!first.includes("greek"));
    assert.ok(!first.includes("vietnamese"));
    assert.ok(!first.includes("italic"));
  } finally {
    globalThis.fetch = originalFetch;
    clearFontCache();
  }
});

test("captureOptions sets font.cssText when non-empty and font: false when empty", () => {
  const originalGetComputedStyle = globalThis.getComputedStyle;
  const { el, doc } = createMockDom();
  globalThis.getComputedStyle = doc.defaultView.getComputedStyle;
  try {
    const card = el("div", { backgroundColor: "rgb(15, 20, 25)" }, ["Hi"]);
    const withCss = captureOptions(card as unknown as HTMLElement, 2, undefined, "@font-face{}");
    assert.deepEqual(withCss.font, { cssText: "@font-face{}" });

    const withEmpty = captureOptions(card as unknown as HTMLElement, 2, undefined, "");
    assert.equal(withEmpty.font, false);
  } finally {
    globalThis.getComputedStyle = originalGetComputedStyle;
  }
});

test("withCaptureSession reuses one context across 20 parts, updates dimensions/scale/dpi, and destroys on success", async () => {
  const originalGetComputedStyle = globalThis.getComputedStyle;
  const { el, doc } = createMockDom();
  globalThis.getComputedStyle = doc.defaultView.getComputedStyle;

  let createCalls = 0;
  let destroyCalls = 0;
  const snapshots: Array<{
    width: number;
    height: number;
    scale: number;
    dpi: number | null;
    fontFamiliesSize: number;
    font: Options["font"];
  }> = [];

  const driver: CaptureDriver = {
    createContext: (async (node: Node, options?: Options & { autoDestruct?: boolean }) => {
      createCalls++;
      assert.equal(options?.autoDestruct, false);
      const scale = options?.scale ?? 1;
      return {
        __CONTEXT__: true,
        node,
        width: options?.width ?? 0,
        height: options?.height ?? 0,
        scale,
        dpi: scale === 1 ? null : 96 * scale,
        backgroundColor: options?.backgroundColor ?? null,
        font: options?.font ?? {},
        onCloneEachNode: options?.onCloneEachNode ?? null,
        fontFamilies: new Map<string, Set<string>>(),
      } as unknown as Context<Node>;
    }) as CaptureDriver["createContext"],
    destroyContext: () => {
      destroyCalls++;
    },
    domToBlob: (async (ctx: unknown) => {
      const context = ctx as Context<HTMLElement>;
      snapshots.push({
        width: context.width,
        height: context.height,
        scale: context.scale,
        dpi: context.dpi,
        fontFamiliesSize: context.fontFamilies.size,
        font: context.font,
      });
      // Simulate modern-screenshot populating fontFamilies during cloneNode.
      context.fontFamilies.set("inter variable", new Set(["a"]));
      return new Blob(["png"]);
    }) as CaptureDriver["domToBlob"],
    domToCanvas: (async () => ({}) as HTMLCanvasElement) as CaptureDriver["domToCanvas"],
  };

  try {
    const card = el("div", { backgroundColor: "rgb(255, 255, 255)" }, ["Part text"], {
      width: 390,
      height: 500,
    });

    await withCaptureSession(async (session) => {
      for (let i = 0; i < 20; i++) {
        card.offsetHeight = 500 + i * 50;
        const scale = i === 0 ? 1 : 2 + i * 0.1;
        await session.toBlob(card as unknown as HTMLElement, {
          scale,
          fontCssText: "@font-face{font-family:'Inter Variable';}",
        });
      }
    }, driver);

    assert.equal(createCalls, 1, "multi-part export must create exactly one context");
    assert.equal(destroyCalls, 1, "context must be destroyed once after loop");
    assert.equal(snapshots.length, 20);
    assert.equal(snapshots[0].scale, 1);
    assert.equal(snapshots[0].dpi, null);
    assert.equal(snapshots[1].height, 550);
    assert.equal(snapshots[1].scale, 2.1);
    assert.equal(snapshots[1].dpi, 96 * 2.1);
    assert.equal(snapshots[1].fontFamiliesSize, 0, "fontFamilies must be cleared before each call");
    assert.equal(snapshots[19].height, 1450);
    assert.equal(snapshots[19].fontFamiliesSize, 0);
  } finally {
    globalThis.getComputedStyle = originalGetComputedStyle;
  }
});

test("withCaptureSession always calls destroyContext when an error is thrown", async () => {
  const originalGetComputedStyle = globalThis.getComputedStyle;
  const { el, doc } = createMockDom();
  globalThis.getComputedStyle = doc.defaultView.getComputedStyle;

  let destroyCalls = 0;
  const driver: CaptureDriver = {
    createContext: (async (node: Node, options?: Options) =>
      ({
        __CONTEXT__: true,
        node,
        width: options?.width ?? 0,
        height: options?.height ?? 0,
        scale: options?.scale ?? 1,
        dpi: null,
        backgroundColor: null,
        font: options?.font ?? {},
        onCloneEachNode: options?.onCloneEachNode ?? null,
        fontFamilies: new Map(),
      }) as unknown as Context<Node>) as CaptureDriver["createContext"],
    destroyContext: () => {
      destroyCalls++;
    },
    domToBlob: (async () => {
      throw new Error("Simulated capture failure");
    }) as CaptureDriver["domToBlob"],
    domToCanvas: (async () => ({}) as HTMLCanvasElement) as CaptureDriver["domToCanvas"],
  };

  try {
    const card = el("div", {}, ["Fail test"]);
    await assert.rejects(
      () =>
        withCaptureSession(
          (session) => session.toBlob(card as unknown as HTMLElement, { scale: 2, fontCssText: "" }),
          driver
        ),
      /Simulated capture failure/
    );
    assert.equal(destroyCalls, 1);
  } finally {
    globalThis.getComputedStyle = originalGetComputedStyle;
  }
});

test("captureAnimatedLayers reuses one shared context and cached filtered font.cssText for base and renderMask", async () => {
  clearFontCache();
  const originalFetch = globalThis.fetch;
  const originalGetComputedStyle = globalThis.getComputedStyle;
  const originalOffscreenCanvas = globalThis.OffscreenCanvas;

  const { el, doc } = createMockDom();
  globalThis.getComputedStyle = doc.defaultView.getComputedStyle;

  const fetchedUrls: string[] = [];
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    fetchedUrls.push(url);
    return new Response(new Uint8Array([0x77, 0x4f, 0x46, 0x32]), {
      status: 200,
      headers: { "content-type": "font/woff2" },
    });
  }) as typeof fetch;

  class MockOffscreenCanvas {
    width: number;
    height: number;
    constructor(width: number, height: number) {
      this.width = width;
      this.height = height;
    }
    getContext() {
      return { drawImage: () => undefined };
    }
  }
  globalThis.OffscreenCanvas = MockOffscreenCanvas as unknown as typeof OffscreenCanvas;

  let createCalls = 0;
  let destroyCalls = 0;
  const canvasCalls: Array<{
    backgroundColor: string | null;
    font: Options["font"];
    hasOnClone: boolean;
  }> = [];

  const driver: CaptureDriver = {
    createContext: (async (node: Node, options?: Options & { autoDestruct?: boolean }) => {
      createCalls++;
      assert.equal(options?.autoDestruct, false);
      const scale = options?.scale ?? 1;
      return {
        __CONTEXT__: true,
        node,
        width: options?.width ?? 0,
        height: options?.height ?? 0,
        scale,
        dpi: scale === 1 ? null : 96 * scale,
        backgroundColor: options?.backgroundColor ?? null,
        font: options?.font ?? {},
        onCloneEachNode: options?.onCloneEachNode ?? null,
        fontFamilies: new Map<string, Set<string>>(),
      } as unknown as Context<Node>;
    }) as CaptureDriver["createContext"],
    destroyContext: () => {
      destroyCalls++;
    },
    domToBlob: (async () => new Blob()) as CaptureDriver["domToBlob"],
    domToCanvas: (async (ctx: unknown) => {
      const context = ctx as Context<HTMLElement>;
      canvasCalls.push({
        backgroundColor: context.backgroundColor,
        font: context.font,
        hasOnClone: typeof context.onCloneEachNode === "function",
      });
      return {
        width: 2,
        height: 2,
        getContext: () => ({
          getImageData: () => ({
            data: new Uint8ClampedArray([
              0, 0, 0, 0, 0, 0, 0, 255, 0, 0, 0, 0, 0, 0, 0, 255,
            ]),
          }),
        }),
      } as unknown as HTMLCanvasElement;
    }) as CaptureDriver["domToCanvas"],
  };

  try {
    const { captureAnimatedLayers } = await import("../src/lib/animatedExport.ts");
    const videoEl = el("div", { backgroundColor: "rgb(0, 0, 0)" }, [], {
      dataset: { videoFit: "cover" },
      selector: "[data-video]",
    });
    const card = el("div", { fontFamily: '"Inter Variable", sans-serif', backgroundColor: "rgb(255, 255, 255)" }, [
      el("p", { fontFamily: '"Inter Variable", sans-serif' }, ["Video caption"]),
      videoEl,
    ]);

    const { maskData } = await captureAnimatedLayers(
      card as unknown as HTMLElement,
      videoEl as unknown as HTMLElement,
      2,
      driver
    );

    assert.equal(createCalls, 1, "animated export must share 1 context across base and renderMask");
    assert.equal(destroyCalls, 1, "shared context must be destroyed after base and renderMask");
    assert.equal(fetchedUrls.length, 1, "only 1 Latin subset fetched and reused for both passes");
    assert.equal(canvasCalls.length, 2);
    assert.equal(canvasCalls[0].backgroundColor, "rgb(255, 255, 255)");
    assert.equal(canvasCalls[1].backgroundColor, null);
    assert.deepEqual(canvasCalls[0].font, canvasCalls[1].font, "renderMask must reuse exact filtered font.cssText");
    assert.notEqual(canvasCalls[1].font, false);
    assert.deepEqual(maskData.bounds, { x: 1, y: 0, width: 1, height: 2 });
  } finally {
    globalThis.fetch = originalFetch;
    globalThis.getComputedStyle = originalGetComputedStyle;
    globalThis.OffscreenCanvas = originalOffscreenCanvas;
    clearFontCache();
  }
});

class FakeElement {
  id = "";
  offsetWidth = 390;
  offsetHeight = 600;
  style: { width: string; height: string } = { width: "100%", height: "100px" };
  private attrs = new Set<string>();

  constructor(attrs: string[] = []) {
    for (const attr of attrs) {
      this.attrs.add(attr);
    }
  }

  hasAttribute(name: string) {
    return this.attrs.has(name);
  }
}

class FakeImageElement extends FakeElement {}
class FakeTableElement extends FakeElement {}

test("captureOptions preserves table width while resetting non-table widths", () => {
  const prev = {
    HTMLElement: globalThis.HTMLElement,
    HTMLImageElement: globalThis.HTMLImageElement,
    HTMLTableElement: globalThis.HTMLTableElement,
    getComputedStyle: globalThis.getComputedStyle,
  };

  Object.assign(globalThis, {
    HTMLElement: FakeElement,
    HTMLImageElement: FakeImageElement,
    HTMLTableElement: FakeTableElement,
    getComputedStyle: () => ({ backgroundColor: "rgb(255, 255, 255)" }),
  });

  try {
    const root = new FakeElement();
    root.id = "card-root";
    const options = captureOptions(root as unknown as HTMLElement, 3);
    assert.equal(options.width, 390);
    assert.equal(options.height, 600);

    const table = new FakeTableElement();
    table.style.width = "100%";
    table.style.height = "120px";
    options.onCloneEachNode?.(table as unknown as Node);
    assert.equal(table.style.height, "auto");
    assert.equal(table.style.width, "100%");

    const div = new FakeElement();
    div.style.width = "358px";
    div.style.height = "80px";
    options.onCloneEachNode?.(div as unknown as Node);
    assert.equal(div.style.height, "auto");
    assert.equal(div.style.width, "auto");

    const img = new FakeImageElement();
    img.style.width = "40px";
    img.style.height = "40px";
    options.onCloneEachNode?.(img as unknown as Node);
    assert.equal(img.style.height, "40px");
    assert.equal(img.style.width, "40px");
  } finally {
    Object.assign(globalThis, prev);
  }
});

test("export markdown CSS wraps code, tables, and text and uses logical prose properties", () => {
  const css = fs.readFileSync(new URL("../src/styles/global.css", import.meta.url), "utf8");
  assert.match(css, /\.ap \.md \* \+ p,/);
  assert.match(css, /\.ap \.md \{\s*overflow-wrap: anywhere;/);
  assert.match(
    css,
    /\.ap \.md pre \{[\s\S]*white-space: pre-wrap;[\s\S]*overflow-wrap: anywhere;[\s\S]*overflow-x: hidden;/,
  );
  assert.match(
    css,
    /\.ap \.md table \{[\s\S]*width: 100%;[\s\S]*table-layout: fixed;[\s\S]*border-collapse: collapse;/,
  );
  assert.match(css, /\.ap \.md ul \{[\s\S]*padding-inline-start: 1\.5rem;/);
  assert.match(css, /\.ap \.md ol \{[\s\S]*padding-inline-start: 1\.5rem;/);
  assert.match(
    css,
    /\.ap \.md blockquote \{[\s\S]*border-inline-start: 4px solid var\(--ap-line\);[\s\S]*padding-inline-start: 0\.75rem;/,
  );
});

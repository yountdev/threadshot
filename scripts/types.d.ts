// Ambient types for scripts/ and extension/ checked by tsconfig.scripts.json.

declare namespace browser {
  namespace action {
    interface Tab {
      id?: number;
    }
    const onClicked: {
      addListener(callback: (tab: Tab) => void | Promise<void>): void;
    };
  }
  namespace scripting {
    function executeScript(details: {
      target: { tabId: number };
      world?: "ISOLATED" | "MAIN";
      func: () => void;
    }): Promise<unknown>;
  }
}

declare module "fontkit" {
  interface FontGlyphPath {
    scale(scaleX: number, scaleY: number): FontGlyphPath;
    translate(dx: number, dy: number): FontGlyphPath;
    toSVG(): string;
  }
  interface FontGlyph {
    path: FontGlyphPath;
    advanceWidth: number;
  }
  interface Font {
    unitsPerEm: number;
    layout(text: string): { glyphs: FontGlyph[] };
  }
  export function openSync(path: string): Font;
}

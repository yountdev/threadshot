// Generates color token swatches and the visual design system specimen board
// into design/system/ for DESIGN.md.
//
//   node scripts/design/board.mjs
//
// Uses Playwright if installed, or falls back to headless Chrome/Chromium.
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..", "..");
const outDir = join(root, "design", "system");
const swatchDir = join(outDir, "swatches");
mkdirSync(swatchDir, { recursive: true });

const TOKENS = [
  { name: "ink", hex: "#0f1419", note: "18.5:1 on white" },
  { name: "ink-2", hex: "#3a444d", note: "10.1:1 on white" },
  { name: "line", hex: "#d3d9df", note: "Hairline & dividers" },
  { name: "control-border", hex: "#76828d", note: "3.9:1 on white" },
  { name: "canvas", hex: "#e9edf0", note: "Hover & backdrop", bordered: true },
  { name: "accent", hex: "#bf3b0f", note: "5.5:1 on white" },
  { name: "accent-hover", hex: "#a2310c", note: "Primary hover" },
  { name: "accent-press", hex: "#862508", note: "Primary press" },
  { name: "white", hex: "#ffffff", note: "Page background", bordered: true },
];

// Inline SVG swatches for the Color table in DESIGN.md.
for (const { name, hex, bordered } of TOKENS) {
  const stroke = bordered ? ' stroke="#d3d9df" stroke-width="1"' : "";
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 18 18"><rect x="0.5" y="0.5" width="17" height="17" rx="3" fill="${hex}"${stroke}/></svg>\n`;
  writeFileSync(join(swatchDir, `${name}.svg`), svg);
}

/** @param {string} rel */
const fontUri = (rel) => {
  const full = join(root, "node_modules", rel);
  return `data:font/woff2;base64,${readFileSync(full).toString("base64")}`;
};

/** @param {string} name */
const logoUri = (name) => {
  const svg = readFileSync(join(root, "design", "logo", "svg", name), "utf8");
  return `data:image/svg+xml;base64,${Buffer.from(svg).toString("base64")}`;
};

const fonts = `
@font-face{font-family:Archivo;font-weight:100 900;src:url(${fontUri("@fontsource-variable/archivo/files/archivo-latin-wght-normal.woff2")})}
@font-face{font-family:Plex;font-weight:400;src:url(${fontUri("@fontsource/ibm-plex-sans/files/ibm-plex-sans-latin-400-normal.woff2")})}
@font-face{font-family:Plex;font-weight:500;src:url(${fontUri("@fontsource/ibm-plex-sans/files/ibm-plex-sans-latin-500-normal.woff2")})}
@font-face{font-family:Plex;font-weight:600;src:url(${fontUri("@fontsource/ibm-plex-sans/files/ibm-plex-sans-latin-600-normal.woff2")})}
@font-face{font-family:Inter;font-weight:100 900;src:url(${fontUri("@fontsource-variable/inter/files/inter-latin-wght-normal.woff2")})}
`;

const html = `<!doctype html>
<meta charset="utf-8">
<style>${fonts}
*{box-sizing:border-box;margin:0}
html,body{background:#fff;color:#0f1419;font:400 15px/1.45 Plex,system-ui,sans-serif;-webkit-font-smoothing:antialiased}
body{width:1440px;padding:48px 56px 56px}
.top{display:flex;align-items:flex-end;justify-content:space-between;gap:24px;padding-bottom:24px;border-bottom:2px solid #0f1419}
.top-left{display:flex;flex-direction:column;gap:8px}
.brand{display:flex;align-items:center;gap:12px}
.brand img{width:34px;height:34px}
h1{font:800 38px/1 Archivo,sans-serif;letter-spacing:-.02em}
.sub{color:#3a444d;font-size:17px}
.meta{font:600 13px/1.4 Plex,sans-serif;color:#3a444d;text-align:right;font-variant-numeric:tabular-nums}
.section-label{font:800 13px/1 Archivo,sans-serif;letter-spacing:.06em;text-transform:uppercase;color:#3a444d;margin:28px 0 12px}
.swatches{display:grid;grid-template-columns:repeat(9,1fr);gap:12px}
.swatch{border:1px solid #d3d9df;border-radius:6px;overflow:hidden;background:#fff}
.swatch-fill{height:64px}
.swatch-fill.bordered{border-bottom:1px solid #d3d9df}
.swatch-info{padding:10px 11px}
.swatch-name{font:600 13px/1.2 Plex,sans-serif;color:#0f1419}
.swatch-hex{font:500 12px/1.4 ui-monospace,SFMono-Regular,Menlo,monospace;color:#3a444d;margin-top:2px}
.swatch-note{font:400 11px/1.3 Plex,sans-serif;color:#3a444d;margin-top:4px}

.row{display:grid;grid-template-columns:1fr 1fr;gap:20px;margin-top:20px}
.card{border:1px solid #d3d9df;border-radius:6px;overflow:hidden;background:#fff;display:flex;flex-direction:column}
.card-body{padding:24px;flex:1}
.card-foot{padding:11px 16px;border-top:1px solid #d3d9df;color:#3a444d;font:500 13px/1.3 Plex,sans-serif;background:#fff}

/* Typography */
.type-stack{display:flex;flex-direction:column;gap:14px}
.type-row{display:flex;align-items:baseline;justify-content:space-between;gap:16px;padding-bottom:12px;border-bottom:1px solid #e9edf0}
.type-row:last-child{padding-bottom:0;border-bottom:0}
.t-h1{font:800 36px/1.02 Archivo,sans-serif;letter-spacing:-.02em}
.t-h2{font:800 24px/1.15 Archivo,sans-serif;letter-spacing:-.02em}
.t-lead{font:400 18px/1.4 Plex,sans-serif;color:#3a444d}
.t-body{font:400 15px/1.5 Plex,sans-serif}
.t-num{font:600 15px/1.4 Plex,sans-serif;font-variant-numeric:tabular-nums}
.t-export{font:500 15px/1.4 Inter,sans-serif}
.spec{font:500 12px/1.3 ui-monospace,SFMono-Regular,Menlo,monospace;color:#3a444d;white-space:nowrap}

/* Containers & States */
.surfaces{display:grid;grid-template-columns:1fr 1fr;gap:14px}
.panel{border:2px solid #0f1419;background:#fff}
.box{border:1px solid #d3d9df;background:#fff}
.s-head{padding:12px 14px;border-bottom:1px solid #d3d9df;font:800 15px/1.2 Archivo,sans-serif;letter-spacing:-.02em}
.setting-row{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:11px 14px;font-size:14px}
.setting-row+.setting-row{border-top:1px solid #d3d9df}
.muted{color:#3a444d;font-size:13px}
.states-bar{display:flex;flex-wrap:wrap;align-items:center;gap:14px;margin-top:18px;padding-top:16px;border-top:1px solid #d3d9df}
.kbd{display:inline-block;min-width:24px;border-radius:6px;border:1px solid #d3d9df;border-bottom-width:2px;background:#e9edf0;padding:1px 6px;text-align:center;font:600 12px/18px ui-monospace,SFMono-Regular,Menlo,monospace;color:#0f1419}
.focus-demo{outline:2px solid #bf3b0f;outline-offset:2px}
.disabled-demo{opacity:.5}
.err-text{color:#bf3b0f;font:500 13px/1.3 Plex,sans-serif}

/* Controls */
.ctrl-group{display:flex;flex-wrap:wrap;align-items:center;gap:10px}
.ctrl-group+.ctrl-group{margin-top:14px}
.btn{display:inline-flex;height:40px;align-items:center;justify-content:center;gap:8px;border-radius:6px;padding:0 16px;font:600 15px/1 Plex,sans-serif}
.btn-primary{background:#bf3b0f;color:#fff}
.btn-secondary{border:1px solid #0f1419;background:#fff;color:#0f1419}
.btn-sm{height:34px;padding:0 12px;font-size:13px}
.btn-text{display:inline-flex;align-items:center;font:600 14px/1 Plex,sans-serif;color:#3a444d;text-decoration:underline;text-underline-offset:3px;padding:0 4px}
.btn-icon{display:inline-flex;width:40px;height:40px;align-items:center;justify-content:center;border-radius:6px;border:1px solid #76828d;background:#fff;color:#0f1419}
.field{height:40px;border-radius:6px;border:1px solid #76828d;background:#fff;padding:0 12px;font:400 14px/40px Plex,sans-serif;color:#3a444d;min-width:240px}
.link{font:500 14px/1 Plex,sans-serif;color:#bf3b0f;text-decoration:underline;text-underline-offset:3px}
.chip{display:inline-flex;height:34px;align-items:center;border-radius:6px;border:1px solid #0f1419;padding:0 12px;font:600 13px/1 Plex,sans-serif;background:#fff;color:#0f1419}
.chip.active{background:#0f1419;color:#fff}
.tag{display:inline-flex;height:28px;align-items:center;border-radius:6px;border:1px solid #76828d;background:#e9edf0;padding:0 9px;font:600 13px/1 Plex,sans-serif;color:#3a444d}
.tag.active{border-color:#0f1419;background:#0f1419;color:#fff}
.switch{width:40px;height:24px;border-radius:999px;padding:3px;display:inline-flex;align-items:center}
.switch.on{background:#bf3b0f;justify-content:flex-end}
.switch.off{background:#76828d;justify-content:flex-start}
.switch i{display:block;width:18px;height:18px;border-radius:999px;background:#fff}

/* Two systems: Export cards (.ap) */
.ap-stage{background:#e9edf0;padding:22px;display:grid;grid-template-columns:1fr 1fr;gap:16px;align-items:start}
.ap{border-radius:10px;padding:16px;font:400 14px/1.4 Inter,sans-serif}
.ap.light{background:#fff;color:#111;border:1px solid #d3d9df}
.ap.dark{background:#000;color:#f5f5f7;border:1px solid #26262a}
.ap-meta{font-size:12px;margin-bottom:6px;display:flex;gap:6px;align-items:center}
.ap.light .ap-meta{color:#666}
.ap.dark .ap-meta{color:#8e8e93}
.ap-title{font-weight:700;font-size:15px;margin-bottom:8px}
.ap-reply{padding-left:10px;border-left:3px solid #2b87f3;margin-top:10px;font-size:13px}
.ap-reply.d2{border-left-color:#34c759;margin-left:10px}
.ap-wm{display:flex;justify-content:flex-end;align-items:center;gap:4px;margin-top:12px;opacity:.4;font:800 11px/1 Archivo,sans-serif;letter-spacing:-.02em}
.ap-wm img{width:13px;height:13px}
</style>

<div class="top">
  <div class="top-left">
    <div class="brand">
      <img src="${logoUri("threadshot-symbol-small-color.svg")}" alt="">
      <h1>threadshot — design system</h1>
    </div>
    <p class="sub">Ink on white, one vermilion accent, 6px radius, hairline and 2px ink borders. Zero shadows in the site UI.</p>
  </div>
  <div class="meta">Archivo 800 · IBM Plex Sans · Inter<br>4px scale · 6px radius · max-w 1280px</div>
</div>

<div class="section-label">Color tokens</div>
<div class="swatches">
  ${TOKENS.map(
    (token) => `<div class="swatch">
      <div class="swatch-fill${token.bordered ? " bordered" : ""}" style="background:${token.hex}"></div>
      <div class="swatch-info">
        <div class="swatch-name">${token.name}</div>
        <div class="swatch-hex">${token.hex}</div>
        <div class="swatch-note">${token.note}</div>
      </div>
    </div>`
  ).join("")}
</div>

<div class="row">
  <div class="card">
    <div class="card-body">
      <div class="type-stack">
        <div class="type-row"><span class="t-h1">Turn threads into images</span><span class="spec">Archivo 800 · h1</span></div>
        <div class="type-row"><span class="t-h2">Export settings</span><span class="spec">Archivo 800 · h2</span></div>
        <div class="type-row"><span class="t-lead">Clean share cards from five platforms.</span><span class="spec">Plex 400 · text-lg</span></div>
        <div class="type-row"><span class="t-body">Body copy stays plain ink on white with AA+ contrast.</span><span class="spec">Plex 400 · text-base</span></div>
        <div class="type-row"><span class="t-num">01 · 48 · 1,240 · v3.12.0</span><span class="spec">tabular-nums</span></div>
        <div class="type-row"><span class="t-export">Exported share card text uses Inter Variable.</span><span class="spec">Inter · .ap only</span></div>
      </div>
    </div>
    <div class="card-foot">Typography — Archivo display, IBM Plex Sans UI, Inter for exported cards</div>
  </div>

  <div class="card">
    <div class="card-body">
      <div class="surfaces">
        <div class="panel">
          <div class="s-head">.panel (2px ink)</div>
          <div class="setting-row"><span>Export history</span><span class="switch on"><i></i></span></div>
          <div class="setting-row"><span>Thumbnails</span><span class="switch off"><i></i></span></div>
        </div>
        <div class="box">
          <div class="s-head">.box (1px line)</div>
          <div class="setting-row"><span>Card width</span><span class="muted">390px</span></div>
          <div class="setting-row"><span>Theme</span><span class="muted">Light</span></div>
        </div>
      </div>
      <div class="states-bar">
        <span class="btn btn-secondary btn-sm focus-demo">Focus ring</span>
        <span class="btn btn-primary btn-sm disabled-demo">Disabled</span>
        <span class="kbd">⌘</span><span class="kbd">V</span>
        <span class="err-text">Errors use accent text</span>
      </div>
    </div>
    <div class="card-foot">Containers &amp; states — .panel vs .box, focus outline, disabled, .kbd</div>
  </div>
</div>

<div class="row">
  <div class="card">
    <div class="card-body">
      <div class="ctrl-group">
        <span class="btn btn-primary">Download PNG</span>
        <span class="btn btn-secondary">Copy image</span>
        <span class="btn btn-secondary btn-sm">.btn-sm</span>
        <span class="btn-icon" aria-label="Share">↗</span>
        <span class="btn-text">Reset</span>
      </div>
      <div class="ctrl-group">
        <span class="field">https://x.com/user/status/…</span>
        <span class="link">Get a key</span>
      </div>
      <div class="ctrl-group">
        <span class="chip active">X</span>
        <span class="chip">Reddit</span>
        <span class="chip">Hacker News</span>
        <span class="chip">Bluesky</span>
        <span class="chip">Mastodon</span>
      </div>
      <div class="ctrl-group">
        <span class="tag active">#saved</span>
        <span class="tag">#thread</span>
        <span class="tag">#reference</span>
      </div>
    </div>
    <div class="card-foot">Controls &amp; chips — 44px touch targets, 6px radius, solid ink active states</div>
  </div>

  <div class="card">
    <div class="card-body ap-stage">
      <div class="ap light">
        <div class="ap-meta"><b>r/woodworking</b><span>· 2h</span></div>
        <div class="ap-title">Finished my first dovetailed drawer</div>
        <div>Cherry sides, maple bottom, and hardwax oil.</div>
        <div class="ap-reply">Clean joints! What saw did you use?</div>
        <div class="ap-reply d2">A 14 tpi dovetail saw.</div>
        <div class="ap-wm"><img src="${logoUri("threadshot-symbol-small-black.svg")}" alt="">threadshot.app</div>
      </div>
      <div class="ap dark">
        <div class="ap-meta"><b>r/woodworking</b><span>· 2h</span></div>
        <div class="ap-title">Finished my first dovetailed drawer</div>
        <div>Cherry sides, maple bottom, and hardwax oil.</div>
        <div class="ap-reply">Clean joints! What saw did you use?</div>
        <div class="ap-reply d2">A 14 tpi dovetail saw.</div>
        <div class="ap-wm"><img src="${logoUri("threadshot-symbol-small-white.svg")}" alt="">threadshot.app</div>
      </div>
    </div>
    <div class="card-foot">Second system (.ap) — iOS-style light &amp; dark export cards on canvas backdrop</div>
  </div>
</div>
`;

const boardPath = join(outDir, "board.png");

async function renderWithPlaywright() {
  const { chromium } = createRequire(import.meta.url)("playwright");
  const browser = await chromium.launch();
  const page = await browser.newPage({
    viewport: { width: 1440, height: 900 },
    deviceScaleFactor: 2,
  });
  await page.setContent(html);
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({ path: boardPath, fullPage: true });
  await browser.close();
}

function renderWithChrome() {
  const dir = mkdtempSync(join(tmpdir(), "threadshot-design-"));
  const file = join(dir, "board.html");
  writeFileSync(file, html);
  try {
    const bin = ["google-chrome", "chromium", "chromium-browser"].find((cmd) => {
      try {
        execFileSync("which", [cmd], { stdio: "ignore" });
        return true;
      } catch {
        return false;
      }
    });
    if (!bin) {
      throw new Error("Neither Playwright nor Chrome/Chromium was found.");
    }
    execFileSync(
      bin,
      [
        "--headless=new",
        "--no-sandbox",
        "--disable-gpu",
        "--hide-scrollbars",
        "--force-device-scale-factor=2",
        "--window-size=1440,1096",
        `--screenshot=${boardPath}`,
        `file://${file}`,
      ],
      { stdio: "pipe" }
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

try {
  await renderWithPlaywright();
} catch {
  renderWithChrome();
}

console.log("design system swatches and board written to design/system/");

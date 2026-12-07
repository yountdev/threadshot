// Builds public/og.png and public/og/*.png (1200x630), the social preview images, from the real
// renderer's sample Reddit thread and X post. The copy lists every supported source.
//
//   npm run dev          (in another terminal)
//   node scripts/og-image/build.mjs
//
// Needs Playwright with Chromium installed; it is not a project dependency.
import { createRequire } from "node:module";
import { mkdirSync, rmSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { OG_PAGES, ogSlug } from "../../src/lib/ogPages.ts";

const { chromium } = createRequire(import.meta.url)("playwright");
const here = dirname(fileURLToPath(import.meta.url));
const origin = process.env.ORIGIN ?? "http://localhost:4321";
const out = join(here, "..", "..", "public", "og.png");
const sample = join(here, "sample.png");
const sampleX = join(here, "sample-x.png");

const browser = await chromium.launch();

const shot = await browser.newPage({ viewport: { width: 1200, height: 1000 }, deviceScaleFactor: 2 });
await shot.goto(`${origin}/generate?sample=1`, { waitUntil: "domcontentloaded" });
await shot.waitForSelector("#reddit-preview");
await shot.getByText("Appearance", { exact: true }).click();
await shot.getByText("Subreddit icon").click();
await shot.getByText("Profile pictures").click();
await shot.waitForTimeout(600);
await shot.locator("#reddit-preview").screenshot({ path: sample });

await shot.goto(`${origin}/generate?sample=x`, { waitUntil: "domcontentloaded" });
await shot.waitForSelector("#reddit-preview");
await shot.waitForTimeout(600);
await shot.locator("#reddit-preview").screenshot({ path: sampleX });

const page = await browser.newPage({ viewport: { width: 1200, height: 630 }, deviceScaleFactor: 1 });
await page.goto(`file://${join(here, "og.html")}`);
await page.evaluate(() => document.fonts.ready);
await page.screenshot({ path: out });

const outDir = join(here, "..", "..", "public", "og");
mkdirSync(outDir, { recursive: true });
for (const [path, { kicker, title, summary }] of Object.entries(OG_PAGES)) {
  const url = new URL(pathToFileURL(join(here, "og-page.html")));
  url.search = new URLSearchParams({ kicker, title, summary }).toString();
  await page.goto(url.href);
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({ path: join(outDir, `${ogSlug(path)}.png`) });
}

await browser.close();
rmSync(sample);
rmSync(sampleX);
console.log(`wrote ${out}`);

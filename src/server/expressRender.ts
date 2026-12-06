import puppeteer from "@cloudflare/puppeteer";

export class RenderError extends Error {}

interface RenderResult {
  png?: string;
  name?: string;
  error?: string;
  post?: { sourceUrl?: unknown; title?: unknown };
  settings?: unknown;
  thumbnail?: string;
}

const bytesOf = (dataUrl: string) =>
  Uint8Array.from(atob(dataUrl.slice(dataUrl.indexOf(",") + 1)), (char) => char.charCodeAt(0));

// Opens the editor in render mode and collects the PNG it makes with the same
// code as a download. Browser Run stops a browser after 60 seconds on the
// Workers Free plan, so loading and rendering together stay well under that.
type BrowserBinding = Parameters<typeof puppeteer.launch>[0];

export const renderImage = async (binding: BrowserBinding, url: string) => {
  let browser: Awaited<ReturnType<typeof puppeteer.launch>>;
  try {
    browser = await puppeteer.launch(binding);
  } catch {
    throw new RenderError("Threadshot is busy making another image. Try again in a few seconds.");
  }
  try {
    const page = await browser.newPage();
    await page.setViewport({ width: 1280, height: 1600 });
    await page.goto(url, { waitUntil: "domcontentloaded", timeout: 15_000 });
    await page.waitForFunction("window.__threadshotRender !== undefined", { timeout: 30_000 });
    const result = (await page.evaluate("window.__threadshotRender")) as RenderResult;
    if (result.error || !result.png) {
      throw new RenderError(result.error || "The image couldn't be made.");
    }
    return {
      bytes: bytesOf(result.png),
      name: result.name || "threadshot.png",
      post: result.post ?? null,
      settings: result.settings ?? null,
      thumbnail: result.thumbnail ? bytesOf(result.thumbnail) : null,
    };
  } catch (error) {
    if (error instanceof RenderError) {
      throw error;
    }
    throw new RenderError("The post took too long to load. Try again.");
  } finally {
    await browser.close().catch(() => undefined);
  }
};

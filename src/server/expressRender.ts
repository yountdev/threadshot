import puppeteer from "@cloudflare/puppeteer";

import { isThumbnail, THUMBNAIL_MAX_BYTES } from "./historyCore";
import { pngInfo } from "./sharesCore";

export class RenderError extends Error {}

interface RenderResult {
  png?: string;
  name?: string;
  error?: string;
  post?: { sourceUrl?: unknown; title?: unknown };
  settings?: unknown;
  thumbnail?: string;
}

const PNG_DATA_PREFIX = "data:image/png;base64,";
const JPEG_DATA_PREFIX = "data:image/jpeg;base64,";
const MAX_RENDER_PNG_BYTES = 15 * 1024 * 1024;
const MAX_RENDER_WIDTH = 16384;
const MAX_RENDER_HEIGHT = 32768;

const decodeDataUrl = (dataUrl: unknown, prefix: string, maxBytes: number): Uint8Array<ArrayBuffer> | null => {
  if (typeof dataUrl !== "string" || !dataUrl.startsWith(prefix)) {
    return null;
  }
  const encoded = dataUrl.slice(prefix.length);
  const maxEncoded = Math.ceil((maxBytes * 4) / 3) + 4;
  if (!encoded || encoded.length > maxEncoded) {
    return null;
  }
  try {
    const bytes = Uint8Array.from(atob(encoded), (char) => char.charCodeAt(0));
    return bytes.length <= maxBytes ? bytes : null;
  } catch {
    return null;
  }
};

const decodePng = (dataUrl: unknown): Uint8Array<ArrayBuffer> | null => {
  const bytes = decodeDataUrl(dataUrl, PNG_DATA_PREFIX, MAX_RENDER_PNG_BYTES);
  const info = bytes ? pngInfo(bytes) : null;
  if (
    !bytes ||
    !info ||
    info.width < 1 ||
    info.height < 1 ||
    info.width > MAX_RENDER_WIDTH ||
    info.height > MAX_RENDER_HEIGHT
  ) {
    return null;
  }
  return bytes;
};

const decodeThumbnail = (dataUrl: unknown): Uint8Array<ArrayBuffer> | null => {
  const bytes = decodeDataUrl(dataUrl, JPEG_DATA_PREFIX, THUMBNAIL_MAX_BYTES);
  return bytes && isThumbnail(bytes) ? bytes : null;
};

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
    const bytes = decodePng(result.png);
    if (!bytes) {
      throw new RenderError("The image couldn't be made.");
    }
    return {
      bytes,
      name: typeof result.name === "string" && result.name ? result.name : "threadshot.png",
      post: result.post ?? null,
      settings: result.settings ?? null,
      thumbnail: result.thumbnail ? decodeThumbnail(result.thumbnail) : null,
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

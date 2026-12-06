import type { APIRoute } from "astro";
import { env } from "cloudflare:workers";

import { database, nowMs } from "../../server/accounts";
import { limitVisitor, visitorOf } from "../../server/edge";
import { checkQuota, EXPRESS_QUOTA, type QuotaStore } from "../../server/exportQuota";
import { bearerKey, expressStyle, expressTarget, renderUrl } from "../../server/expressCore";
import { recordExport, saveThumbnail } from "../../server/history";
import { cleanExportEntry, isThumbnail } from "../../server/historyCore";
import { thumbnailStore } from "../../server/thumbnails";
import { renderImage, RenderError } from "../../server/expressRender";
import { shortcutKeyUser } from "../../server/shortcutKeys";

// Express Mode in the Siri Shortcut: a link (or a Reddit thread read in
// Safari) in, the finished PNG out, for the Share sheet. Answers are plain
// text so the shortcut can show them as they are.
const say = (status: number, message: string, headers: HeadersInit = {}) =>
  new Response(message, {
    status,
    headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store", ...headers },
  });

const NO_KEY =
  "Express Mode needs your shortcut key. Make one in Settings on threadshot.app, then paste it into the shortcut.";

// Like an export from the editor, into history when the account keeps it.
const saveToHistory = async (
  db: D1Database,
  userId: string,
  image: Awaited<ReturnType<typeof renderImage>>,
  waitUntil: (promise: Promise<unknown>) => void
) => {
  const entry = image.post && cleanExportEntry({ ...image.post, kind: "png", settings: image.settings });
  if (!entry) {
    return;
  }
  const saved = await recordExport(db, userId, entry, waitUntil);
  const store = thumbnailStore();
  if (saved.id && saved.thumbnail && store && image.thumbnail && isThumbnail(image.thumbnail)) {
    await saveThumbnail(db, store, userId, saved.id, image.thumbnail);
  }
};

const readBody = async (request: Request) => {
  try {
    const body = (await request.json()) as Record<string, unknown>;
    return {
      input: typeof body.input === "string" ? body.input : "",
      style: typeof body.style === "string" ? body.style : "",
    };
  } catch {
    return { input: "", style: "" };
  }
};

export const POST: APIRoute = async (context) => {
  const key = bearerKey(context.request.headers.get("authorization"));
  if (!key) {
    return say(401, NO_KEY);
  }
  const db = database();
  const store = env.LIMITS as QuotaStore | undefined;
  if (!db || !store || !env.BROWSER) {
    return say(503, "Express Mode is unavailable right now. Turn it off in the shortcut to use the editor.");
  }
  let userId: string | null;
  try {
    userId = await shortcutKeyUser(db, key, nowMs());
  } catch {
    return say(503, "Accounts are unavailable right now. Try again later.");
  }
  if (!userId) {
    return say(401, "That shortcut key doesn't work any more. Make a new one in Settings on threadshot.app.");
  }
  if ((await limitVisitor("EXPRESS_LIMIT", context, userId)) > 0) {
    return say(429, "That's a lot of images at once. Wait a minute and try again.", { "Retry-After": "60" });
  }

  const body = await readBody(context.request);
  const target = expressTarget(body.input, context.url.host);
  if ("error" in target) {
    return say(400, target.error);
  }
  const style = expressStyle(body.style);
  if ("error" in style) {
    return say(400, style.error);
  }

  const visitor = visitorOf(context);
  try {
    const quota = await checkQuota(store, userId, { visitor, limits: EXPRESS_QUOTA });
    if (!quota.available) {
      return say(
        429,
        quota.reason === "site"
          ? "Express Mode has made all the images it can today. Turn it off in the shortcut to use the editor."
          : "You've used Express Mode a lot today. Turn it off in the shortcut to use the editor.",
        { "Retry-After": String(quota.retryAfter) }
      );
    }
  } catch {
    return say(503, "Express Mode is unavailable right now. Turn it off in the shortcut to use the editor.");
  }

  try {
    const image = await renderImage(env.BROWSER, renderUrl(context.url.origin, target.path, style.code));
    const waitUntil = (promise: Promise<unknown>) => context.locals.cfContext.waitUntil(promise);
    // Only an image made counts, so a busy or slow browser costs nothing.
    waitUntil(checkQuota(store, userId, { spend: true, visitor, limits: EXPRESS_QUOTA }).catch(() => undefined));
    if ((await limitVisitor("HISTORY_LIMIT", context, userId)) === 0) {
      waitUntil(saveToHistory(db, userId, image, waitUntil).catch(() => undefined));
    }
    return new Response(image.bytes, {
      headers: {
        "Content-Type": "image/png",
        "Content-Disposition": `inline; filename="${image.name.replace(/[^\w.-]/g, "")}"`,
        "Cache-Control": "no-store",
      },
    });
  } catch (error) {
    return say(502, error instanceof RenderError ? error.message : "The image couldn't be made. Try again.");
  }
};

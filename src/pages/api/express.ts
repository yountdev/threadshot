import type { APIRoute } from "astro";
import { env } from "cloudflare:workers";

import { HOUR_MS } from "../../lib/time";
import { database, nowMs } from "../../server/accounts";
import { clientIpOf, limitVisitor } from "../../server/edge";
import { type QuotaDb } from "../../server/exportQuota";
import {
  bearerKey,
  expressStyle,
  expressTarget,
  renderUrl,
  runExpressWithQuota,
} from "../../server/expressCore";
import { renderImage, RenderError } from "../../server/expressRender";
import { recordExport, saveThumbnail } from "../../server/history";
import { cleanExportEntry, isThumbnail } from "../../server/historyCore";
import { readLimitedBody } from "../../server/img";
import { shortcutKeyUser, touchShortcutKey } from "../../server/shortcutKeys";
import { thumbnailStore } from "../../server/thumbnails";

const MAX_EXPRESS_BYTES = 2_000_000;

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

const readBody = async (request: Request): Promise<{ input: string; style: string } | null> => {
  const bytes = await readLimitedBody(request, MAX_EXPRESS_BYTES).catch(() => null);
  if (!bytes) {
    return null;
  }
  try {
    const body = JSON.parse(new TextDecoder().decode(bytes)) as Record<string, unknown>;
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
  const clientIp = clientIpOf(context);
  const visitor = clientIp ?? "unknown";
  if ((await limitVisitor("AUTH_LIMIT", context, `express:${visitor}`)) > 0) {
    return say(429, "That's a lot of images at once. Wait a minute and try again.", { "Retry-After": "60" });
  }
  const db = database();
  if (!db || !env.BROWSER) {
    return say(503, "Express Mode is unavailable right now. Turn it off in the shortcut to use the editor.");
  }
  let keyOwner: { user_id: string; last_used_at: number | null } | null;
  try {
    keyOwner = await shortcutKeyUser(db, key);
  } catch {
    return say(503, "Accounts are unavailable right now. Try again later.");
  }
  if (!keyOwner) {
    return say(401, "That shortcut key doesn't work any more. Make a new one in Settings on threadshot.app.");
  }
  const userId = keyOwner.user_id;
  if (
    (await limitVisitor("EXPRESS_LIMIT", context, userId)) > 0 ||
    (clientIp !== null && (await limitVisitor("EXPRESS_LIMIT", context, clientIp)) > 0)
  ) {
    return say(429, "That's a lot of images at once. Wait a minute and try again.", { "Retry-After": "60" });
  }

  const body = await readBody(context.request);
  if (!body) {
    return say(413, "That Reddit thread is too long to send.");
  }
  const target = expressTarget(body.input, context.url.host);
  if ("error" in target) {
    return say(400, target.error);
  }
  const style = expressStyle(body.style);
  if ("error" in style) {
    return say(400, style.error);
  }

  const waitUntil = (promise: Promise<unknown>) => context.locals.cfContext.waitUntil(promise);
  const outcome = await runExpressWithQuota({
    db: db as unknown as QuotaDb,
    userId,
    clientIp,
    onAllowed: () => {
      const now = nowMs();
      if (keyOwner.last_used_at === null || now - keyOwner.last_used_at >= HOUR_MS) {
        waitUntil(touchShortcutKey(db, key, now).catch(() => undefined));
      }
    },
    render: () => renderImage(env.BROWSER, renderUrl(context.url.origin, target.path, style.code)),
  });

  if (outcome.status === "quota-error") {
    return say(503, "Express Mode is unavailable right now. Turn it off in the shortcut to use the editor.");
  }
  if (outcome.status === "quota") {
    return say(
      429,
      outcome.quota.reason === "site"
        ? "Express Mode has made all the images it can today. Turn it off in the shortcut to use the editor."
        : "You've used Express Mode a lot today. Turn it off in the shortcut to use the editor.",
      { "Retry-After": String(outcome.quota.retryAfter) }
    );
  }
  if (outcome.status === "render-error") {
    return say(
      502,
      outcome.error instanceof RenderError
        ? outcome.error.message
        : "The image couldn't be made. Try again."
    );
  }

  const image = outcome.value;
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
};

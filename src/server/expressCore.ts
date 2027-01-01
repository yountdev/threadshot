// Express Mode: what the Siri Shortcut sends, turned into the editor page that
// Browser Run opens and captures. See scripts/build-shortcut.mjs.
import { editorTargetInText, mastodonTargetInText } from "../lib/links.ts";
import { decodeStyle } from "../lib/styleCode.ts";
import { checkQuota, EXPRESS_QUOTA, type QuotaDb, type QuotaResult } from "./exportQuota.ts";

// The shortcut's script on a Reddit page in Safari answers with this and the
// thread, encoded as for the editor's #t= fragment (src/lib/threadLink.ts).
export const THREAD_PREFIX = "threadshot-thread:";
const MAX_THREAD_LENGTH = 1_900_000;

export const KEY_PREFIX = "tsk_";

export type ExpressTarget = { path: string } | { error: string };

export const expressTarget = (input: string, ownHost?: string): ExpressTarget => {
  const text = input.trim();
  if (text.startsWith(THREAD_PREFIX)) {
    const encoded = text.slice(THREAD_PREFIX.length).trim();
    if (!encoded || encoded.length > MAX_THREAD_LENGTH || !/^[\w-]+$/.test(encoded)) {
      return { error: "That Reddit thread couldn't be read." };
    }
    return { path: `/generate?from=reddit#t=${encoded}` };
  }
  const target = editorTargetInText(text, ownHost) ?? mastodonTargetInText(text, ownHost);
  if (!target) {
    return { error: "That isn't a link to a post on X, Reddit, Hacker News, Bluesky or Mastodon." };
  }
  if (target.platform === "reddit") {
    return {
      error: "Reddit posts are read from the page. Open the post in Safari, tap Share and choose Threadshot.",
    };
  }
  return { path: target.path };
};

// A style code, a whole style link, or nothing for the default style.
export type ExpressStyle = { code: string | null } | { error: string };

export const expressStyle = (input: string): ExpressStyle => {
  const text = input.trim();
  if (!text) {
    return { code: null };
  }
  const code = /(?:\/style\/)?([\w-]+)\/?$/.exec(text)?.[1] ?? "";
  return decodeStyle(code)
    ? { code }
    : { error: "The style code in the shortcut isn't valid. Copy it again from a style link." };
};

// The editor in render mode: no controls, and the finished image left on the
// page for Browser Run to collect.
export const renderUrl = (origin: string, path: string, styleCode: string | null) => {
  const url = new URL(path, origin);
  url.searchParams.set("render", "1");
  if (styleCode) {
    url.searchParams.set("style", styleCode);
  }
  return url.toString();
};

export const bearerKey = (header: string | null) => {
  const match = /^Bearer\s+(\S+)$/i.exec(header?.trim() ?? "");
  return match && match[1].startsWith(KEY_PREFIX) ? match[1] : null;
};

export type ExpressQuotaOutcome<T> =
  | { status: "ok"; value: T }
  | { status: "quota"; quota: Extract<QuotaResult, { available: false }> }
  | { status: "quota-error" }
  | { status: "render-error"; error: unknown };

// Checks Express Mode daily quota without spending before rendering, then
// spends quota only after the render succeeds so failed renders never burn quota.
export const runExpressWithQuota = async <T>({
  db,
  userId,
  clientIp,
  now,
  onAllowed,
  render,
}: {
  db: QuotaDb;
  userId: string;
  clientIp: string | null;
  now?: Date;
  onAllowed?: () => void;
  render: () => Promise<T>;
}): Promise<ExpressQuotaOutcome<T>> => {
  try {
    const quota = await checkQuota(db, userId, {
      spend: false,
      visitor: clientIp,
      now,
      limits: EXPRESS_QUOTA,
    });
    if (!quota.available) {
      return { status: "quota", quota };
    }
  } catch {
    return { status: "quota-error" };
  }
  onAllowed?.();
  try {
    const value = await render();
    await checkQuota(db, userId, {
      spend: true,
      visitor: clientIp,
      now,
      limits: EXPRESS_QUOTA,
    }).catch(() => undefined);
    return { status: "ok", value };
  } catch (error) {
    return { status: "render-error", error };
  }
};

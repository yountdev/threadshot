// Upload to the photo service: checks and parsing that don't need the
// Worker runtime, so node tests can import them.

import { isPublicHost } from "../lib/mastodon.ts";

export const PHOTO_MAX_BYTES = 25 * 1024 * 1024;
export const PHOTO_URL_MAX = 500;
export const PHOTO_KEY_MAX = 200;
export const PHOTO_TIMEOUT_MS = 30_000;

export type ImageType = "png" | "jpeg" | "gif" | "webp";

export const IMAGE_MIME: Record<ImageType, string> = {
  png: "image/png",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
};

const startsWith = (bytes: Uint8Array, at: number, signature: number[]) =>
  bytes.length >= at + signature.length && signature.every((byte, index) => bytes[at + index] === byte);

export const sniffImageType = (bytes: Uint8Array): ImageType | null => {
  if (startsWith(bytes, 0, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) {
    return "png";
  }
  if (startsWith(bytes, 0, [0xff, 0xd8, 0xff])) {
    return "jpeg";
  }
  if (startsWith(bytes, 0, [0x47, 0x49, 0x46, 0x38]) && (bytes[4] === 0x37 || bytes[4] === 0x39) && bytes[5] === 0x61) {
    return "gif";
  }
  if (startsWith(bytes, 0, [0x52, 0x49, 0x46, 0x46]) && startsWith(bytes, 8, [0x57, 0x45, 0x42, 0x50])) {
    return "webp";
  }
  return null;
};

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1"]);

export type UrlCheck = { ok: true; url: string } | { ok: false; error: string };

export interface UploadUrlOptions {
  allowLocal?: boolean;
  ownHost?: string;
}

// https to a public host on the default port, or http to this machine when
// local development is explicitly allowed.
export const validateUploadUrl = (raw: unknown, options: UploadUrlOptions = {}): UrlCheck => {
  if (typeof raw !== "string" || !raw.trim() || raw.trim().length > PHOTO_URL_MAX) {
    return { ok: false, error: "Enter an upload URL of up to 500 characters." };
  }
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    return { ok: false, error: "That isn't a valid URL." };
  }
  const isLocal = Boolean(options.allowLocal) && url.protocol === "http:" && LOCAL_HOSTS.has(url.hostname);
  if (url.protocol !== "https:" && !isLocal) {
    return { ok: false, error: "The upload URL must start with https://." };
  }
  if (url.username || url.password) {
    return { ok: false, error: "The upload URL can't contain a username or password." };
  }
  if (!isLocal && url.port !== "") {
    return { ok: false, error: "The upload URL must use the default HTTPS port." };
  }
  if (!isLocal && !isPublicHost(url.hostname, options.ownHost)) {
    return { ok: false, error: "The upload URL must be a public host name." };
  }
  url.hash = "";
  return { ok: true, url: url.href };
};

export type KeyCheck = { ok: true; key: string } | { ok: false; error: string };

// Goes into a header, so printable ASCII only.
export const validateUploadKey = (raw: unknown): KeyCheck => {
  if (typeof raw !== "string") {
    return { ok: false, error: "That key isn't valid." };
  }
  const key = raw.trim();
  if (!key || key.length > PHOTO_KEY_MAX || !/^[\x21-\x7e]+$/.test(key)) {
    return { ok: false, error: "That key isn't valid." };
  }
  return { ok: true, key };
};

export type UploadResult = { ok: true; url: string } | { ok: false; message: string };

const FALLBACK = "The photo service didn't accept that image.";

export const parseUploadResponse = (status: number, body: string): UploadResult => {
  const text = body.trim();
  if (status >= 200 && status < 300 && text.startsWith("SUCCESS: ")) {
    const link = text.slice("SUCCESS: ".length).trim();
    try {
      const url = new URL(link);
      if ((url.protocol === "https:" || url.protocol === "http:") && !/\s/.test(link)) {
        return { ok: true, url: url.href };
      }
    } catch {
      // Falls through to the failure below.
    }
    return { ok: false, message: "The photo service sent back a link that can't be used." };
  }
  const reason = text.replace(/^ERR:\s*/, "").replace(/\s+/g, " ").slice(0, 200);
  if (status >= 200 && status < 300) {
    return { ok: false, message: "The photo service sent back something unexpected." };
  }
  return { ok: false, message: reason || `${FALLBACK} (${status})` };
};

export interface PhotoUploadSettings {
  url: string | null;
  key: string | null;
}

export interface PhotoUploadEnv {
  PHOTO_UPLOAD_URL?: string;
  PHOTO_UPLOAD_KEY?: string;
}

// The account's own value when set, else the Worker's default. An invalid
// stored or default URL counts as none. The Worker's key only ever goes to
// the Worker's URL, so an account's own URL needs its own key. Only admins
// get the Worker's default; everyone else brings their own service.
export const resolveConfig = (
  user: PhotoUploadSettings | null,
  serverEnv: PhotoUploadEnv,
  allowDefault = true,
  options: UploadUrlOptions = {}
) => {
  const env = allowDefault ? serverEnv : {};
  const own = user?.url ? validateUploadUrl(user.url, options) : null;
  const fallback = env.PHOTO_UPLOAD_URL ? validateUploadUrl(env.PHOTO_UPLOAD_URL, options) : null;
  const url = own?.ok ? own.url : fallback?.ok ? fallback.url : null;
  const usingDefaultKey = !user?.key && !own?.ok;
  const key = user?.key || (usingDefaultKey ? env.PHOTO_UPLOAD_KEY : null) || null;
  return {
    url,
    key,
    usingDefaultUrl: !own?.ok,
    usingDefaultKey,
    defaultUrl: allowDefault ? (fallback?.ok ? fallback.url : null) : null,
  };
};

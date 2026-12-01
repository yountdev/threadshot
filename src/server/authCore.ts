// Account helpers with no Worker bindings, so the tests can load them.

import { SAVED_OPTIONS } from "../lib/savedOptions.ts";

export const SESSION_COOKIE = "ts_session";
export const SESSION_DAYS = 60;
export const CHALLENGE_SECONDS = 5 * 60;
export const RECOVERY_CODE_COUNT = 10;

const MAX_SETTINGS_BYTES = 8 * 1024;
const MAX_NAME_LENGTH = 60;

export const base64url = (bytes: Uint8Array) =>
  btoa(String.fromCharCode(...bytes))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/, "");

export const randomToken = (byteCount = 32) =>
  base64url(crypto.getRandomValues(new Uint8Array(byteCount)));

export const sha256Hex = async (text: string) => {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
};

export const hmacSha256Hex = async (key: string, text: string) => {
  const cryptoKey = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(key),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const mac = await crypto.subtle.sign("HMAC", cryptoKey, new TextEncoder().encode(text));
  return [...new Uint8Array(mac)].map((b) => b.toString(16).padStart(2, "0")).join("");
};

// Hashes to look a recovery code up by, newest scheme first. With a key, codes
// are stored as HMACs; plain SHA-256 stays as a fallback for codes made before.
export const recoveryCodeHashes = async (code: string, key?: string | null) =>
  key ? [await hmacSha256Hex(key, code), await sha256Hex(code)] : [await sha256Hex(code)];

// No 0, 1, I or O, so a code read off paper can't be mistyped between them.
const CODE_ALPHABET = "23456789ABCDEFGHJKLMNPQRSTUVWXYZ";
const CODE_LENGTH = 10;

// 32 symbols divide 256 evenly, so taking each byte mod 32 is unbiased.
export const generateRecoveryCode = () => {
  const bytes = crypto.getRandomValues(new Uint8Array(CODE_LENGTH));
  const chars = [...bytes].map((b) => CODE_ALPHABET[b % CODE_ALPHABET.length]).join("");
  return `${chars.slice(0, 5)}-${chars.slice(5)}`;
};

export const generateRecoveryCodes = (count = RECOVERY_CODE_COUNT) =>
  Array.from({ length: count }, generateRecoveryCode);

// Accepts any case, spaces or dashes. Null when it can't be a code.
export const normalizeRecoveryCode = (input: string) => {
  const chars = input.toUpperCase().replace(/[\s-]/g, "");
  if (chars.length !== CODE_LENGTH || [...chars].some((char) => !CODE_ALPHABET.includes(char))) {
    return null;
  }
  return `${chars.slice(0, 5)}-${chars.slice(5)}`;
};

// Passkeys made on dev.threadshot.app and threadshot.app share the parent
// domain as their relying party; anything else (localhost) uses its own host.
export const relyingParty = (url: URL) => {
  const host = url.hostname;
  const rpID = host === "threadshot.app" || host.endsWith(".threadshot.app") ? "threadshot.app" : host;
  return { rpID, origin: url.origin };
};

// Only the saved option names, with plain values, under a size cap.
export const sanitizeSettings = (input: unknown): Record<string, string | number | boolean> | null => {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    return null;
  }
  const allowed = new Set<string>(SAVED_OPTIONS);
  const out: Record<string, string | number | boolean> = {};
  for (const [key, value] of Object.entries(input)) {
    if (!allowed.has(key)) {
      continue;
    }
    if (typeof value === "boolean" || (typeof value === "number" && Number.isFinite(value))) {
      out[key] = value;
    } else if (typeof value === "string" && value.length <= 500) {
      out[key] = value;
    }
  }
  return JSON.stringify(out).length <= MAX_SETTINGS_BYTES ? out : null;
};

export const cleanPasskeyName = (input: unknown) => {
  if (typeof input !== "string") {
    return null;
  }
  const name = input.replace(/\s+/g, " ").trim().slice(0, MAX_NAME_LENGTH);
  return name || null;
};

// A starting name for a new passkey; people can rename it on /account.
export const defaultPasskeyName = (userAgent: string, transports: string[] = []) => {
  const isExternal =
    transports.length > 0 &&
    transports.every((transport) => ["usb", "nfc", "ble"].includes(transport));
  if (isExternal) {
    return "Security key";
  }
  if (/iPhone/.test(userAgent)) return "iPhone";
  if (/iPad/.test(userAgent)) return "iPad";
  if (/Android/.test(userAgent)) return "Android";
  if (/Macintosh/.test(userAgent)) return "Mac";
  if (/Windows/.test(userAgent)) return "Windows";
  if (/CrOS/.test(userAgent)) return "Chromebook";
  if (/Linux/.test(userAgent)) return "Linux";
  return "Passkey";
};

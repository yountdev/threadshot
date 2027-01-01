// Account helpers with no Worker bindings, so the tests can load them.

import { SAVED_OPTIONS, type SavedOption } from "../lib/savedOptions.ts";
import { isValidStyleOption } from "../lib/styleCode.ts";

export const SESSION_COOKIE = "ts_session";
export const HOST_SESSION_COOKIE = "__Host-ts_session";
export const sessionCookieName = (url: URL) =>
  url.protocol === "https:" ? HOST_SESSION_COOKIE : SESSION_COOKIE;
export const SESSION_DAYS = 60;
export const CHALLENGE_SECONDS = 5 * 60;
const RECOVERY_CODE_COUNT = 10;

const MAX_SETTINGS_BYTES = 8 * 1024;
const MAX_NAME_LENGTH = 60;

export const base64url = (bytes: Uint8Array) =>
  btoa(String.fromCharCode(...bytes))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/, "");

export const randomToken = (byteCount = 32) =>
  base64url(crypto.getRandomValues(new Uint8Array(byteCount)));

export const toHex = (bytes: ArrayBuffer) =>
  [...new Uint8Array(bytes)].map((byte) => byte.toString(16).padStart(2, "0")).join("");

export const sha256Hex = async (text: string) =>
  toHex(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)));

export const hmacSha256Hex = async (key: string, text: string) => {
  const cryptoKey = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(key),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  return toHex(await crypto.subtle.sign("HMAC", cryptoKey, new TextEncoder().encode(text)));
};

export const constantTimeEqual = (a: string, b: string): boolean => {
  if (a.length !== b.length) {
    return false;
  }
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
};

// Hashes to look a recovery code up by, newest scheme first. With a key, codes
// are stored as HMACs; plain SHA-256 stays as a fallback for codes made before.
export const recoveryCodeHashes = async (code: string, key?: string | null) =>
  key ? [await hmacSha256Hex(key, code), await sha256Hex(code)] : [await sha256Hex(code)];

// No 0, 1, I or O, so a code read off paper can't be mistyped between them.
const CODE_ALPHABET = "23456789ABCDEFGHJKLMNPQRSTUVWXYZ";
const CODE_LENGTH = 10;

// 32 symbols divide 256 evenly, so taking each byte mod 32 is unbiased.
const generateRecoveryCode = () => {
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

// Each host is its own relying party, so passkeys made on dev.threadshot.app
// (separate D1) never show up in the threadshot.app picker, or the reverse.
export const relyingParty = (url: URL) => ({ rpID: url.hostname, origin: url.origin });

// Only known saved options with rule-validated values, under a size cap.
export const sanitizeSettings = (input: unknown): Record<string, string | number | boolean> | null => {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    return null;
  }
  const allowed = new Set<string>(SAVED_OPTIONS);
  const out: Record<string, string | number | boolean> = {};
  for (const [key, value] of Object.entries(input)) {
    if (!allowed.has(key) || !isValidStyleOption(key as SavedOption, value)) {
      continue;
    }
    out[key] = value as string | number | boolean;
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

// Checked in order: Android also says it's Linux.
const DEVICE_NAMES: [RegExp, string][] = [
  [/iPhone/, "iPhone"],
  [/iPad/, "iPad"],
  [/Android/, "Android"],
  [/Macintosh/, "Mac"],
  [/Windows/, "Windows"],
  [/CrOS/, "Chromebook"],
  [/Linux/, "Linux"],
];

// A starting name for a new passkey; people can rename it on /account.
export const defaultPasskeyName = (userAgent: string, transports: string[] = []) => {
  const isExternal =
    transports.length > 0 &&
    transports.every((transport) => ["usb", "nfc", "ble"].includes(transport));
  if (isExternal) {
    return "Security key";
  }
  return DEVICE_NAMES.find(([pattern]) => pattern.test(userAgent))?.[1] ?? "Passkey";
};

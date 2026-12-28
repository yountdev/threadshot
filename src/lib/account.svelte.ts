import type {
  PublicKeyCredentialCreationOptionsJSON,
  PublicKeyCredentialRequestOptionsJSON,
} from "@simplewebauthn/browser";

import type { ExportKind } from "./animated";
import { downloadBlob } from "./download";
import type { Platform } from "./platforms";

export interface Passkey {
  id: string;
  name: string;
  synced: boolean;
  createdAt: number;
  lastUsedAt: number | null;
}

export interface AccountUser {
  createdAt: number;
  historyEnabled: boolean;
  thumbnailsEnabled: boolean;
  // False on a version of the site without thumbnail storage.
  thumbnailsAvailable: boolean;
  // Shows "Upload to photo service" in the editor. Off by default.
  photoUploadEnabled: boolean;
  // Only for listed admins; the routes behind it check again.
  isAdmin: boolean;
  // May export videos up to LONG_VIDEO_MAX_SECONDS.
  longVideos?: boolean;
  settings: Record<string, unknown> | null;
  settingsVersion: number;
  passkeys: Passkey[];
  recoveryCodesLeft: number;
  // The key Express Mode in the Siri Shortcut signs in with.
  shortcutKey: { createdAt: number; lastUsedAt: number | null } | null;
}

export interface PhotoUploadSettings {
  url: string | null;
  hasKey: boolean;
  usingDefaultUrl: boolean;
  defaultUrl: string | null;
  usingDefaultKey: boolean;
}

export interface SavedStyle {
  id: string;
  name: string;
  settings: Record<string, unknown>;
  createdAt: number;
  updatedAt: number;
}

export interface HistoryEntry {
  id: string;
  createdAt: number;
  platform: Platform;
  sourceUrl: string;
  title: string;
  kind: ExportKind;
  // Every format made from the post.
  kinds: ExportKind[];
  settings: Record<string, unknown> | null;
  hasThumbnail: boolean;
  pinnedAt: number | null;
  tags: string[];
  // The entry's public link while it's up.
  share: { id: string; expiresAt: number; held: boolean } | null;
}

export interface PublicLink {
  id: string;
  createdAt: number;
  expiresAt: number;
  status: "live" | "held";
  title: string;
  sourceUrl: string;
  platform: string;
}

export interface NewShare {
  sourceUrl: string;
  title: string;
  altText: string;
  exportId: string | null;
}

export interface HistoryTag {
  name: string;
  count: number;
}

export interface HistoryPage {
  exports: HistoryEntry[];
  next: string | null;
  // Only on the first page.
  pinned?: HistoryEntry[];
  tags?: HistoryTag[];
}

export interface ExportRecord {
  sourceUrl: string;
  title: string;
  kind: ExportKind;
  settings: Record<string, unknown>;
}

class AccountError extends Error {
  constructor(
    message: string,
    readonly status = 0
  ) {
    super(message);
  }
}

// Survives the page load that follows signing in with a recovery code.
const NEEDS_PASSKEY_KEY = "threadshot:needs-passkey";

const rememberNeedsPasskey = (value: boolean) => {
  try {
    if (value) {
      sessionStorage.setItem(NEEDS_PASSKEY_KEY, "1");
    } else {
      sessionStorage.removeItem(NEEDS_PASSKEY_KEY);
    }
  } catch {
    // Storage blocked: the banner just won't come back after a reload.
  }
};

const readNeedsPasskey = () => {
  try {
    return sessionStorage.getItem(NEEDS_PASSKEY_KEY) === "1";
  } catch {
    return false;
  }
};

const isCanceled = (error: unknown) =>
  error instanceof Error && (error.name === "NotAllowedError" || error.name === "AbortError");

const TRY_AGAIN = "Something went wrong. Please try again.";

const request = async (path: string, init?: RequestInit): Promise<Response> => {
  let res: Response;
  try {
    res = await fetch(path, init);
  } catch {
    throw new AccountError("Couldn't reach Threadshot. Check your connection.");
  }
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new AccountError(data.error ?? TRY_AGAIN, res.status);
  }
  return res;
};

const send = async <T>(path: string, method: string, body?: unknown, keepalive = false): Promise<T> => {
  const res = await request(path, {
    method,
    headers: body === undefined ? undefined : { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
    keepalive,
  });
  return res.json().catch(() => ({}));
};

// Deleting something that's already gone counts as done.
const ignoreNotFound = (error: unknown) => {
  if (!(error instanceof AccountError && error.status === 404)) {
    throw error;
  }
};

// The signed-in account, shared by the header menu, the editor and /account.
class AccountStore {
  // Null until /api/me answers.
  isAvailable = $state<boolean | null>(null);
  user = $state<AccountUser | null>(null);
  turnstileSiteKey = $state<string | null>(null);
  // The account's saved styles, oldest first. Null until loaded.
  styles = $state<SavedStyle[] | null>(null);
  stylesMax = $state(20);
  private stylesLoading: Promise<void> | null = null;
  // Set after signing in with a recovery code, until a new passkey is added.
  needsPasskey = $state(typeof sessionStorage === "undefined" ? false : readNeedsPasskey());
  isSheetOpen = $state(false);
  // Why the sheet opened, shown under its title, such as a GIF export.
  sheetReason = $state<string | null>(null);

  private loading: Promise<void> | null = null;
  private refreshId = 0;
  private stylesOwner: number | null = null;
  private listeners = new Set<(user: AccountUser | null) => void>();

  get isSignedIn() {
    return this.user !== null;
  }

  // Called with the account after each load, so the editor can apply settings.
  onChange = (listener: (user: AccountUser | null) => void) => {
    this.listeners.add(listener);
    if (this.isAvailable !== null) {
      listener(this.user);
    }
    return () => this.listeners.delete(listener);
  };

  load = () => {
    this.loading ??= this.refresh().catch((problem) => {
      this.loading = null;
      throw problem;
    });
    return this.loading;
  };

  refresh = async () => {
    const id = ++this.refreshId;
    try {
      const data = await send<{
        available: boolean;
        user: AccountUser | null;
        turnstileSiteKey?: string | null;
      }>("/api/me", "GET");
      if (id !== this.refreshId) {
        return;
      }
      this.isAvailable = data.available;
      if (data.user?.createdAt !== this.user?.createdAt) {
        this.styles = null;
      }
      this.user = data.user;
      this.turnstileSiteKey = data.turnstileSiteKey ?? null;
    } catch {
      if (id !== this.refreshId) {
        return;
      }
      this.loading = null;
      this.isAvailable = false;
      this.user = null;
      this.styles = null;
    }
    for (const listener of this.listeners) {
      listener(this.user);
    }
  };

  private setNeedsPasskey(value: boolean) {
    this.needsPasskey = value;
    rememberNeedsPasskey(value);
  }

  openSheet = (reason?: string) => {
    this.sheetReason = typeof reason === "string" ? reason : null;
    this.isSheetOpen = true;
  };

  closeSheet = () => {
    this.isSheetOpen = false;
  };

  // Returns the recovery codes to show once, or null if the person canceled.
  createAccount = async (options: {
    historyEnabled: boolean;
    settings: Record<string, unknown>;
    turnstileToken?: string | null;
  }) => {
    const { startRegistration } = await import("@simplewebauthn/browser");
    const start = await send<{
      challengeId: string;
      options: PublicKeyCredentialCreationOptionsJSON;
    }>("/api/auth/register-options", "POST", {
      mode: "register",
      turnstileToken: options.turnstileToken,
    });
    let response;
    try {
      response = await startRegistration({ optionsJSON: start.options });
    } catch (error) {
      if (isCanceled(error)) {
        return null;
      }
      throw new AccountError("This browser couldn't make a passkey.");
    }
    const done = await send<{ recoveryCodes: string[] }>("/api/auth/register-verify", "POST", {
      challengeId: start.challengeId,
      response,
      historyEnabled: options.historyEnabled,
      settings: options.settings,
    });
    await this.refresh();
    if (!Array.isArray(done.recoveryCodes)) {
      throw new AccountError(
        "Your account was made, but its recovery codes didn't arrive. Make new ones from your account."
      );
    }
    return done.recoveryCodes;
  };

  // True once signed in; false if the person canceled.
  signIn = async () => {
    const { startAuthentication } = await import("@simplewebauthn/browser");
    const start = await send<{
      challengeId: string;
      options: PublicKeyCredentialRequestOptionsJSON;
    }>("/api/auth/login-options", "POST", {});
    let response;
    try {
      response = await startAuthentication({ optionsJSON: start.options });
    } catch (error) {
      if (isCanceled(error)) {
        return false;
      }
      throw new AccountError("This browser couldn't use a passkey.");
    }
    await send("/api/auth/login-verify", "POST", { challengeId: start.challengeId, response });
    await this.refresh();
    return true;
  };

  recover = async (code: string) => {
    await send("/api/auth/recover", "POST", { code });
    this.setNeedsPasskey(true);
    await this.refresh();
  };

  addPasskey = async () => {
    const { startRegistration } = await import("@simplewebauthn/browser");
    const start = await send<{
      challengeId: string;
      options: PublicKeyCredentialCreationOptionsJSON;
    }>("/api/auth/register-options", "POST", { mode: "add" });
    let response;
    try {
      response = await startRegistration({ optionsJSON: start.options });
    } catch (error) {
      if (isCanceled(error)) {
        return false;
      }
      if (error instanceof Error && error.name === "InvalidStateError") {
        throw new AccountError("That device already has a passkey on this account.");
      }
      throw new AccountError("This browser couldn't make a passkey.");
    }
    await send("/api/auth/register-verify", "POST", { challengeId: start.challengeId, response });
    this.setNeedsPasskey(false);
    await this.refresh();
    return true;
  };

  renamePasskey = async (id: string, name: string) => {
    await send(`/api/me/passkeys/${encodeURIComponent(id)}`, "PATCH", { name });
    await this.refresh();
  };

  removePasskey = async (id: string) => {
    await send(`/api/me/passkeys/${encodeURIComponent(id)}`, "DELETE");
    await this.refresh();
  };

  newRecoveryCodes = async () => {
    const { recoveryCodes } = await send<{ recoveryCodes: string[] }>(
      "/api/me/recovery-codes",
      "POST"
    );
    await this.refresh();
    return recoveryCodes;
  };

  // Shown once: only its hash is kept.
  newShortcutKey = async () => {
    const { key, createdAt } = await send<{ key: string; createdAt: number }>("/api/me/shortcut-key", "POST");
    if (this.user) {
      this.user.shortcutKey = { createdAt, lastUsedAt: null };
    }
    return key;
  };

  removeShortcutKey = async () => {
    await send("/api/me/shortcut-key", "DELETE");
    if (this.user) {
      this.user.shortcutKey = null;
    }
  };

  setHistoryEnabled = async (historyEnabled: boolean) => {
    await send("/api/me", "PATCH", { historyEnabled });
    if (this.user) {
      this.user.historyEnabled = historyEnabled;
    }
  };

  setThumbnailsEnabled = async (thumbnailsEnabled: boolean) => {
    await send("/api/me", "PATCH", { thumbnailsEnabled });
    if (this.user) {
      this.user.thumbnailsEnabled = thumbnailsEnabled;
    }
  };

  setPhotoUploadEnabled = async (photoUploadEnabled: boolean) => {
    await send("/api/me", "PATCH", { photoUploadEnabled });
    if (this.user) {
      this.user.photoUploadEnabled = photoUploadEnabled;
    }
  };

  // Fire and forget: a failure never gets in the way of the download. The
  // thumbnail is captured early to match the exported card, and uploaded only
  // if the server says it will keep it.
  // Resolves to the new entry's id (null when history skipped it), as soon
  // as it's recorded; the thumbnail follows on its own.
  recordExport = async (record: ExportRecord, makeThumbnail?: () => Promise<Blob | null>): Promise<string | null> => {
    if (!this.user?.historyEnabled) {
      return null;
    }
    const wantsThumbnail = this.user.thumbnailsEnabled && makeThumbnail;
    let recorded: { id: string | null; thumbnail?: boolean } = { id: null, thumbnail: false };
    try {
      const res = await fetch("/api/me/exports", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(record),
        keepalive: !wantsThumbnail,
      });
      if (res.ok) {
        recorded = (await res.json()) as { id: string | null; thumbnail?: boolean };
      }
    } catch {
      // Fire and forget: a failure never gets in the way of the download.
    }
    const { id, thumbnail } = recorded;
    if (wantsThumbnail && id && thumbnail) {
      void (async () => {
        const blob = await makeThumbnail();
        if (blob) {
          await fetch(`/api/me/exports/${encodeURIComponent(id)}/thumbnail`, {
            method: "PUT",
            headers: { "Content-Type": "image/jpeg" },
            body: blob,
            keepalive: true,
          });
        }
      })().catch(() => undefined);
    }
    return id;
  };

  // Makes a public link in steps: the link, the images after the first,
  // then the first, which puts the link live.
  createShare = async (share: NewShare, images: Blob[]) => {
    const { id, expiresAt } = await send<{ id: string; expiresAt: number }>("/api/me/shares", "POST", {
      ...share,
      ...(images.length > 1 ? { parts: images.length } : {}),
    });
    const put = (image: Blob, part: number) =>
      request(`/api/me/shares/${encodeURIComponent(id)}/image${part > 1 ? `?part=${part}` : ""}`, {
        method: "PUT",
        headers: { "Content-Type": image.type },
        body: image,
      });
    for (const [index, image] of images.entries()) {
      if (index) {
        await put(image, index + 1);
      }
    }
    const res = await put(images[0], 1);
    const data: { expiresAt?: number } = await res.json().catch(() => ({}));
    return {
      id,
      url: new URL(`/s/${id}`, location.origin).href,
      expiresAt: data.expiresAt ?? expiresAt,
      parts: images.length,
    };
  };

  // Sends the image to the photo service and returns its link.
  uploadToPhotoService = async (image: Blob) => {
    const res = await request("/api/me/photo-upload", {
      method: "POST",
      headers: { "Content-Type": image.type },
      body: image,
    });
    return ((await res.json()) as { url: string }).url;
  };

  photoUploadSettings = () => send<PhotoUploadSettings>("/api/me/photo-upload/settings", "GET");

  // null puts a value back to the server's default.
  savePhotoUploadSettings = (change: { url?: string | null; key?: string | null }) =>
    send<PhotoUploadSettings>("/api/me/photo-upload/settings", "PUT", change);

  listShares = () => send<{ shares: PublicLink[]; available: boolean }>("/api/me/shares", "GET");

  deleteShare = async (id: string) => {
    await send(`/api/me/shares/${encodeURIComponent(id)}`, "DELETE").catch(ignoreNotFound);
  };

  deleteAllShares = () => send<{ deleted: number }>("/api/me/shares", "DELETE");

  listExports = (before: string | null = null, filter: { tag?: string | null; search?: string } = {}) => {
    const query = new URLSearchParams();
    if (before) {
      query.set("before", before);
    }
    if (filter.tag) {
      query.set("tag", filter.tag);
    }
    if (filter.search?.trim()) {
      query.set("q", filter.search.trim());
    }
    const search = query.toString();
    return send<HistoryPage>(search ? `/api/me/exports?${search}` : "/api/me/exports", "GET");
  };

  updateExport = async (id: string, change: { pinned?: boolean; tags?: string[] }) =>
    (await send<{ entry: HistoryEntry }>(`/api/me/exports/${encodeURIComponent(id)}`, "PATCH", change)).entry;

  deleteExport = async (id: string, keepalive = false) => {
    await send(`/api/me/exports/${encodeURIComponent(id)}`, "DELETE", undefined, keepalive).catch(
      ignoreNotFound
    );
  };

  clearExports = () => send("/api/me/exports", "DELETE");

  downloadData = async () => {
    const res = await request("/api/me/data");
    downloadBlob(await res.blob(), "threadshot-account.json");
  };

  saveSettings = async (settings: Record<string, unknown>) => {
    if (!this.user) {
      return false;
    }
    try {
      const { version } = await send<{ version: number }>("/api/me/settings", "PUT", { settings });
      this.user.settings = settings;
      this.user.settingsVersion = version;
      return true;
    } catch {
      return false;
    }
  };

  resetSettings = async () => {
    await send("/api/me/settings", "DELETE");
    if (this.user) {
      this.user.settings = null;
      this.user.settingsVersion = 0;
    }
  };

  // Loads once per account; later calls reuse the list.
  loadStyles = () => {
    const owner = this.user?.createdAt;
    if (owner === undefined || this.styles) {
      return Promise.resolve();
    }
    if (this.stylesLoading && this.stylesOwner !== owner) {
      this.stylesLoading = null;
    }
    if (!this.stylesLoading) {
      this.stylesOwner = owner;
      const promise = send<{ styles: SavedStyle[]; max: number }>("/api/me/styles", "GET")
        .then(({ styles, max }) => {
          if (this.user?.createdAt === owner) {
            this.styles = styles;
            this.stylesMax = max;
          }
        })
        .finally(() => {
          if (this.stylesLoading === promise) {
            this.stylesLoading = null;
          }
        });
      this.stylesLoading = promise;
    }
    return this.stylesLoading;
  };

  // Saving under a name that's taken replaces that style.
  saveStyle = async (name: string, settings: Record<string, unknown>) => {
    const { style } = await send<{ style: SavedStyle }>("/api/me/styles", "POST", { name, settings });
    const others = (this.styles ?? []).filter((item) => item.id !== style.id);
    this.styles = [...others, style].sort((a, b) => a.createdAt - b.createdAt);
    return style;
  };

  deleteStyle = async (id: string) => {
    await send(`/api/me/styles/${encodeURIComponent(id)}`, "DELETE").catch(ignoreNotFound);
    this.styles = (this.styles ?? []).filter((item) => item.id !== id);
  };

  signOut = async () => {
    await send("/api/auth/logout", "POST").catch(() => undefined);
    this.setNeedsPasskey(false);
    await this.refresh();
  };

  deleteAccount = async () => {
    await send("/api/me", "DELETE");
    this.setNeedsPasskey(false);
    await this.refresh();
  };
}

export const account = new AccountStore();

export const errorMessage = (error: unknown) => (error instanceof AccountError ? error.message : TRY_AGAIN);

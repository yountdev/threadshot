import type {
  AuthenticationResponseJSON,
  PublicKeyCredentialCreationOptionsJSON,
  PublicKeyCredentialRequestOptionsJSON,
  RegistrationResponseJSON,
} from "@simplewebauthn/browser";

import type { ExportKind } from "./animated";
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

export class AccountError extends Error {
  readonly status: number;

  constructor(message: string, status = 0) {
    super(message);
    this.status = status;
  }
}

// Survives the page load that follows signing in with a recovery code.
export const NEEDS_PASSKEY_KEY = "threadshot:needs-passkey";

const isCanceled = (error: unknown) =>
  error instanceof Error && (error.name === "NotAllowedError" || error.name === "AbortError");

const TRY_AGAIN = "Something went wrong. Please try again.";

// Deleting something that's already gone counts as done.
const ignoreNotFound = (error: unknown) => {
  if (!(error instanceof AccountError && error.status === 404)) {
    throw error;
  }
};

export interface AccountState {
  isAvailable: boolean | null;
  user: AccountUser | null;
  turnstileSiteKey: string | null;
  styles: SavedStyle[] | null;
  stylesMax: number;
  needsPasskey: boolean;
  isSheetOpen: boolean;
  sheetReason: string | null;
}

export const createAccountState = (needsPasskey = false): AccountState => ({
  isAvailable: null,
  user: null,
  turnstileSiteKey: null,
  styles: null,
  stylesMax: 20,
  needsPasskey,
  isSheetOpen: false,
  sheetReason: null,
});

export interface AccountAdapter {
  fetch: typeof fetch;
  origin: () => string;
  downloadBlob: (blob: Blob, filename: string) => void;
  rememberNeedsPasskey: (value: boolean) => void;
  startRegistration: (
    options: PublicKeyCredentialCreationOptionsJSON
  ) => Promise<RegistrationResponseJSON>;
  startAuthentication: (
    options: PublicKeyCredentialRequestOptionsJSON
  ) => Promise<AuthenticationResponseJSON>;
}

export class AccountCore {
  private state: AccountState;
  private adapter: AccountAdapter;
  private stylesLoading: Promise<void> | null = null;
  private loading: Promise<void> | null = null;
  private refreshId = 0;
  private stylesOwner: number | null = null;
  private listeners = new Set<(user: AccountUser | null) => void>();

  constructor(state: AccountState, adapter: AccountAdapter) {
    this.state = state;
    this.adapter = adapter;
  }

  private request = async (path: string, init?: RequestInit): Promise<Response> => {
    let res: Response;
    try {
      res = await this.adapter.fetch(path, init);
    } catch {
      throw new AccountError("Couldn't reach Threadshot. Check your connection.");
    }
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      throw new AccountError(data.error ?? TRY_AGAIN, res.status);
    }
    return res;
  };

  private send = async <T>(
    path: string,
    method: string,
    body?: unknown,
    keepalive = false
  ): Promise<T> => {
    const res = await this.request(path, {
      method,
      headers: body === undefined ? undefined : { "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
      keepalive,
    });
    return res.json().catch(() => ({}));
  };

  get isSignedIn() {
    return this.state.user !== null;
  }

  // Called with the account after each load, so the editor can apply settings.
  onChange = (listener: (user: AccountUser | null) => void) => {
    this.listeners.add(listener);
    if (this.state.isAvailable !== null) {
      listener(this.state.user);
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
      const data = await this.send<{
        available: boolean;
        user: AccountUser | null;
        turnstileSiteKey?: string | null;
      }>("/api/me", "GET");
      if (id !== this.refreshId) {
        return;
      }
      this.state.isAvailable = data.available;
      if (data.user?.createdAt !== this.state.user?.createdAt) {
        this.state.styles = null;
      }
      this.state.user = data.user;
      this.state.turnstileSiteKey = data.turnstileSiteKey ?? null;
    } catch {
      if (id !== this.refreshId) {
        return;
      }
      this.loading = null;
      this.state.isAvailable = false;
      this.state.user = null;
      this.state.styles = null;
    }
    for (const listener of this.listeners) {
      listener(this.state.user);
    }
  };

  private setNeedsPasskey(value: boolean) {
    this.state.needsPasskey = value;
    this.adapter.rememberNeedsPasskey(value);
  }

  openSheet = (reason?: string) => {
    this.state.sheetReason = typeof reason === "string" ? reason : null;
    this.state.isSheetOpen = true;
  };

  closeSheet = () => {
    this.state.isSheetOpen = false;
  };

  // Returns the recovery codes to show once, or null if the person canceled.
  createAccount = async (options: {
    historyEnabled: boolean;
    settings: Record<string, unknown>;
    turnstileToken?: string | null;
  }) => {
    const start = await this.send<{
      challengeId: string;
      options: PublicKeyCredentialCreationOptionsJSON;
    }>("/api/auth/register-options", "POST", {
      mode: "register",
      turnstileToken: options.turnstileToken,
    });
    let response: RegistrationResponseJSON;
    try {
      response = await this.adapter.startRegistration(start.options);
    } catch (error) {
      if (isCanceled(error)) {
        return null;
      }
      throw new AccountError("This browser couldn't make a passkey.");
    }
    const done = await this.send<{ recoveryCodes: string[] }>("/api/auth/register-verify", "POST", {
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
    const start = await this.send<{
      challengeId: string;
      options: PublicKeyCredentialRequestOptionsJSON;
    }>("/api/auth/login-options", "POST", {});
    let response: AuthenticationResponseJSON;
    try {
      response = await this.adapter.startAuthentication(start.options);
    } catch (error) {
      if (isCanceled(error)) {
        return false;
      }
      throw new AccountError("This browser couldn't use a passkey.");
    }
    await this.send("/api/auth/login-verify", "POST", { challengeId: start.challengeId, response });
    await this.refresh();
    return true;
  };

  recover = async (code: string) => {
    await this.send("/api/auth/recover", "POST", { code });
    this.setNeedsPasskey(true);
    await this.refresh();
  };

  addPasskey = async () => {
    const start = await this.send<{
      challengeId: string;
      options: PublicKeyCredentialCreationOptionsJSON;
    }>("/api/auth/register-options", "POST", { mode: "add" });
    let response: RegistrationResponseJSON;
    try {
      response = await this.adapter.startRegistration(start.options);
    } catch (error) {
      if (isCanceled(error)) {
        return false;
      }
      if (error instanceof Error && error.name === "InvalidStateError") {
        throw new AccountError("That device already has a passkey on this account.");
      }
      throw new AccountError("This browser couldn't make a passkey.");
    }
    await this.send("/api/auth/register-verify", "POST", { challengeId: start.challengeId, response });
    this.setNeedsPasskey(false);
    await this.refresh();
    return true;
  };

  renamePasskey = async (id: string, name: string) => {
    await this.send(`/api/me/passkeys/${encodeURIComponent(id)}`, "PATCH", { name });
    await this.refresh();
  };

  removePasskey = async (id: string) => {
    await this.send(`/api/me/passkeys/${encodeURIComponent(id)}`, "DELETE");
    await this.refresh();
  };

  newRecoveryCodes = async () => {
    const { recoveryCodes } = await this.send<{ recoveryCodes: string[] }>(
      "/api/me/recovery-codes",
      "POST"
    );
    await this.refresh();
    return recoveryCodes;
  };

  // Shown once: only its hash is kept.
  newShortcutKey = async () => {
    const { key, createdAt } = await this.send<{ key: string; createdAt: number }>(
      "/api/me/shortcut-key",
      "POST"
    );
    if (this.state.user) {
      this.state.user.shortcutKey = { createdAt, lastUsedAt: null };
    }
    return key;
  };

  removeShortcutKey = async () => {
    await this.send("/api/me/shortcut-key", "DELETE");
    if (this.state.user) {
      this.state.user.shortcutKey = null;
    }
  };

  setHistoryEnabled = async (historyEnabled: boolean) => {
    await this.send("/api/me", "PATCH", { historyEnabled });
    if (this.state.user) {
      this.state.user.historyEnabled = historyEnabled;
    }
  };

  setThumbnailsEnabled = async (thumbnailsEnabled: boolean) => {
    await this.send("/api/me", "PATCH", { thumbnailsEnabled });
    if (this.state.user) {
      this.state.user.thumbnailsEnabled = thumbnailsEnabled;
    }
  };

  setPhotoUploadEnabled = async (photoUploadEnabled: boolean) => {
    await this.send("/api/me", "PATCH", { photoUploadEnabled });
    if (this.state.user) {
      this.state.user.photoUploadEnabled = photoUploadEnabled;
    }
  };

  // Fire and forget: a failure never gets in the way of the download. The
  // thumbnail is captured early to match the exported card, and uploaded only
  // if the server says it will keep it.
  // Resolves to the new entry's id (null when history skipped it), as soon
  // as it's recorded; the thumbnail follows on its own.
  recordExport = (
    record: ExportRecord,
    makeThumbnail?: () => Promise<Blob | null>
  ): Promise<string | null> => {
    if (!this.state.user?.historyEnabled) {
      return Promise.resolve(null);
    }
    const wantsThumbnail = this.state.user.thumbnailsEnabled && makeThumbnail;
    const recorded = (async () => {
      const res = await this.adapter.fetch("/api/me/exports", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(record),
        keepalive: !wantsThumbnail,
      });
      if (!res.ok) {
        return { id: null, thumbnail: false };
      }
      return (await res.json()) as { id: string | null; thumbnail?: boolean };
    })().catch(() => ({ id: null, thumbnail: false }));
    recorded
      .then(async ({ id, thumbnail }) => {
        const blob = wantsThumbnail && id && thumbnail ? await makeThumbnail() : null;
        if (id && blob) {
          await this.adapter.fetch(`/api/me/exports/${encodeURIComponent(id)}/thumbnail`, {
            method: "PUT",
            headers: { "Content-Type": "image/jpeg" },
            body: blob,
            keepalive: true,
          });
        }
      })
      .catch(() => undefined);
    return recorded.then(({ id }) => id);
  };

  // Makes a public link in steps: the link, the images after the first,
  // then the first, which puts the link live. On any upload failure, attempts
  // best-effort cleanup of the pending share before rethrowing.
  createShare = async (share: NewShare, images: Blob[]) => {
    const { id, expiresAt } = await this.send<{ id: string; expiresAt: number }>(
      "/api/me/shares",
      "POST",
      {
        ...share,
        ...(images.length > 1 ? { parts: images.length } : {}),
      }
    );
    const put = (image: Blob, part: number) =>
      this.request(`/api/me/shares/${encodeURIComponent(id)}/image${part > 1 ? `?part=${part}` : ""}`, {
        method: "PUT",
        headers: { "Content-Type": image.type },
        body: image,
      });
    try {
      for (const [index, image] of images.entries()) {
        if (index) {
          await put(image, index + 1);
        }
      }
      const res = await put(images[0], 1);
      const data: { expiresAt?: number } = await res.json().catch(() => ({}));
      return {
        id,
        url: new URL(`/s/${id}`, this.adapter.origin()).href,
        expiresAt: data.expiresAt ?? expiresAt,
        parts: images.length,
      };
    } catch (error) {
      await this.deleteShare(id).catch(() => undefined);
      throw error;
    }
  };

  // Sends the image to the photo service and returns its link.
  uploadToPhotoService = async (image: Blob) => {
    const res = await this.request("/api/me/photo-upload", {
      method: "POST",
      headers: { "Content-Type": image.type },
      body: image,
    });
    return ((await res.json()) as { url: string }).url;
  };

  photoUploadSettings = () => this.send<PhotoUploadSettings>("/api/me/photo-upload/settings", "GET");

  // null puts a value back to the server's default.
  savePhotoUploadSettings = (change: { url?: string | null; key?: string | null }) =>
    this.send<PhotoUploadSettings>("/api/me/photo-upload/settings", "PUT", change);

  listShares = () => this.send<{ shares: PublicLink[]; available: boolean }>("/api/me/shares", "GET");

  deleteShare = async (id: string) => {
    await this.send(`/api/me/shares/${encodeURIComponent(id)}`, "DELETE").catch(ignoreNotFound);
  };

  deleteAllShares = () => this.send<{ deleted: number }>("/api/me/shares", "DELETE");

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
    return this.send<HistoryPage>(search ? `/api/me/exports?${search}` : "/api/me/exports", "GET");
  };

  updateExport = async (id: string, change: { pinned?: boolean; tags?: string[] }) =>
    (await this.send<{ entry: HistoryEntry }>(`/api/me/exports/${encodeURIComponent(id)}`, "PATCH", change))
      .entry;

  deleteExport = async (id: string, keepalive = false) => {
    await this.send(`/api/me/exports/${encodeURIComponent(id)}`, "DELETE", undefined, keepalive).catch(
      ignoreNotFound
    );
  };

  clearExports = () => this.send("/api/me/exports", "DELETE");

  downloadData = async () => {
    const res = await this.request("/api/me/data");
    this.adapter.downloadBlob(await res.blob(), "threadshot-account.json");
  };

  saveSettings = async (settings: Record<string, unknown>) => {
    if (!this.state.user) {
      return false;
    }
    try {
      const { version } = await this.send<{ version: number }>("/api/me/settings", "PUT", { settings });
      this.state.user.settings = settings;
      this.state.user.settingsVersion = version;
      return true;
    } catch {
      return false;
    }
  };

  resetSettings = async () => {
    await this.send("/api/me/settings", "DELETE");
    if (this.state.user) {
      this.state.user.settings = null;
      this.state.user.settingsVersion = 0;
    }
  };

  // Loads once per account; later calls reuse the list.
  loadStyles = () => {
    const owner = this.state.user?.createdAt;
    if (owner === undefined || this.state.styles) {
      return Promise.resolve();
    }
    if (this.stylesLoading && this.stylesOwner !== owner) {
      this.stylesLoading = null;
    }
    if (!this.stylesLoading) {
      this.stylesOwner = owner;
      const promise = this.send<{ styles: SavedStyle[]; max: number }>("/api/me/styles", "GET")
        .then(({ styles, max }) => {
          if (this.state.user?.createdAt === owner) {
            this.state.styles = styles;
            this.state.stylesMax = max;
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
    const { style } = await this.send<{ style: SavedStyle }>("/api/me/styles", "POST", {
      name,
      settings,
    });
    const others = (this.state.styles ?? []).filter((item) => item.id !== style.id);
    this.state.styles = [...others, style].sort((a, b) => a.createdAt - b.createdAt);
    return style;
  };

  deleteStyle = async (id: string) => {
    await this.send(`/api/me/styles/${encodeURIComponent(id)}`, "DELETE").catch(ignoreNotFound);
    this.state.styles = (this.state.styles ?? []).filter((item) => item.id !== id);
  };

  signOut = async () => {
    await this.send("/api/auth/logout", "POST").catch(() => undefined);
    this.setNeedsPasskey(false);
    await this.refresh();
  };

  deleteAccount = async () => {
    await this.send("/api/me", "DELETE");
    this.setNeedsPasskey(false);
    await this.refresh();
  };
}

export const errorMessage = (error: unknown) => (error instanceof AccountError ? error.message : TRY_AGAIN);

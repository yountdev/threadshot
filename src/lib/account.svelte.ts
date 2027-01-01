import {
  AccountCore,
  errorMessage,
  NEEDS_PASSKEY_KEY,
  type AccountUser,
  type ExportRecord,
  type HistoryEntry,
  type HistoryPage,
  type HistoryTag,
  type NewShare,
  type Passkey,
  type PhotoUploadSettings,
  type PublicLink,
  type SavedStyle,
} from "./accountCore";
import { downloadBlob } from "./download";

export {
  errorMessage,
  type AccountUser,
  type ExportRecord,
  type HistoryEntry,
  type HistoryPage,
  type HistoryTag,
  type NewShare,
  type Passkey,
  type PhotoUploadSettings,
  type PublicLink,
  type SavedStyle,
};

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

// The signed-in account, shared by the header menu, the editor and /account.
class AccountStore {
  // Null until /api/me answers.
  isAvailable = $state<boolean | null>(null);
  user = $state<AccountUser | null>(null);
  turnstileSiteKey = $state<string | null>(null);
  // The account's saved styles, oldest first. Null until loaded.
  styles = $state<SavedStyle[] | null>(null);
  stylesMax = $state(20);
  // Set after signing in with a recovery code, until a new passkey is added.
  needsPasskey = $state(typeof sessionStorage === "undefined" ? false : readNeedsPasskey());
  isSheetOpen = $state(false);
  // Why the sheet opened, shown under its title, such as a GIF export.
  sheetReason = $state<string | null>(null);

  #core: AccountCore;

  constructor() {
    this.#core = new AccountCore(this, {
      fetch: (...args) => fetch(...args),
      origin: () => location.origin,
      downloadBlob,
      rememberNeedsPasskey,
      startRegistration: async (optionsJSON) => {
        const { startRegistration } = await import("@simplewebauthn/browser");
        return startRegistration({ optionsJSON });
      },
      startAuthentication: async (optionsJSON) => {
        const { startAuthentication } = await import("@simplewebauthn/browser");
        return startAuthentication({ optionsJSON });
      },
    });
  }

  get isSignedIn() {
    return this.#core.isSignedIn;
  }

  onChange = (listener: (user: AccountUser | null) => void) => this.#core.onChange(listener);
  load = () => this.#core.load();
  refresh = () => this.#core.refresh();
  openSheet = (reason?: string) => this.#core.openSheet(reason);
  closeSheet = () => this.#core.closeSheet();
  createAccount = (options: {
    historyEnabled: boolean;
    settings: Record<string, unknown>;
    turnstileToken?: string | null;
  }) => this.#core.createAccount(options);
  signIn = () => this.#core.signIn();
  recover = (code: string) => this.#core.recover(code);
  addPasskey = () => this.#core.addPasskey();
  renamePasskey = (id: string, name: string) => this.#core.renamePasskey(id, name);
  removePasskey = (id: string) => this.#core.removePasskey(id);
  newRecoveryCodes = () => this.#core.newRecoveryCodes();
  newShortcutKey = () => this.#core.newShortcutKey();
  removeShortcutKey = () => this.#core.removeShortcutKey();
  setHistoryEnabled = (historyEnabled: boolean) => this.#core.setHistoryEnabled(historyEnabled);
  setThumbnailsEnabled = (thumbnailsEnabled: boolean) => this.#core.setThumbnailsEnabled(thumbnailsEnabled);
  setPhotoUploadEnabled = (photoUploadEnabled: boolean) =>
    this.#core.setPhotoUploadEnabled(photoUploadEnabled);
  recordExport = (record: ExportRecord, makeThumbnail?: () => Promise<Blob | null>) =>
    this.#core.recordExport(record, makeThumbnail);
  createShare = (share: NewShare, images: Blob[]) => this.#core.createShare(share, images);
  uploadToPhotoService = (image: Blob) => this.#core.uploadToPhotoService(image);
  photoUploadSettings = () => this.#core.photoUploadSettings();
  savePhotoUploadSettings = (change: { url?: string | null; key?: string | null }) =>
    this.#core.savePhotoUploadSettings(change);
  listShares = () => this.#core.listShares();
  deleteShare = (id: string) => this.#core.deleteShare(id);
  deleteAllShares = () => this.#core.deleteAllShares();
  listExports = (before: string | null = null, filter: { tag?: string | null; search?: string } = {}) =>
    this.#core.listExports(before, filter);
  updateExport = (id: string, change: { pinned?: boolean; tags?: string[] }) =>
    this.#core.updateExport(id, change);
  deleteExport = (id: string, keepalive = false) => this.#core.deleteExport(id, keepalive);
  clearExports = () => this.#core.clearExports();
  downloadData = () => this.#core.downloadData();
  saveSettings = (settings: Record<string, unknown>) => this.#core.saveSettings(settings);
  resetSettings = () => this.#core.resetSettings();
  loadStyles = () => this.#core.loadStyles();
  saveStyle = (name: string, settings: Record<string, unknown>) => this.#core.saveStyle(name, settings);
  deleteStyle = (id: string) => this.#core.deleteStyle(id);
  signOut = () => this.#core.signOut();
  deleteAccount = () => this.#core.deleteAccount();
}

export const account = new AccountStore();

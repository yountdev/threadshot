// Shared browser extension manifests, background script, and Safari installer
// generator. Used by scripts/extensions.mjs, scripts/build-extensions.mjs, and
// the prerendered src/pages/extension.sh.ts endpoint.

import { bookmarkSource } from "./bookmarklet.ts";

export const SITE_ORIGIN = "https://threadshot.app";
export const BROWSERS = ["chrome", "edge", "firefox", "safari"] as const;
export const ICON_SIZES = [16, 32, 48, 128] as const;
export const FIREFOX_ID = "extension@threadshot.app";
export const DEFAULT_TITLE = "Send to Threadshot";
export const ERROR_TITLE = "Threadshot cannot run on this page.";
export const BADGE_CLEAR_MS = 4_000;

export type BrowserName = (typeof BROWSERS)[number];

export interface ExtensionFile {
  name: string;
  data: string | Uint8Array;
  executable?: boolean;
}

const DESCRIPTION =
  "Sends the Reddit, X, Hacker News, Bluesky or Mastodon post you are reading to Threadshot.";

const SAFARI_PROMPT =
  'make extension with toolbar button named "threadshot" (icon should be a camera of some sort)';

const icons = () =>
  Object.fromEntries(ICON_SIZES.map((size) => [String(size), `icons/icon-${size}.png`]));

export const manifestFor = (browser: string, version: string): Record<string, unknown> => {
  if (!(BROWSERS as readonly string[]).includes(browser)) {
    throw new Error(`Unknown browser "${browser}".`);
  }
  if (browser === "safari") {
    const symbolIcons = [{ any: "symbol:camera.fill" }];
    return {
      manifest_version: 3,
      name: "Threadshot",
      version,
      description: DESCRIPTION,
      homepage_url: SITE_ORIGIN,
      icon_variants: symbolIcons,
      action: { default_title: DEFAULT_TITLE, icon_variants: symbolIcons },
      permissions: ["activeTab", "scripting"],
      background: {
        preferred_environment: ["document"],
        scripts: ["background.js"],
        type: "module",
      },
      browser_specific_settings: {
        safari: {
          prompt: SAFARI_PROMPT,
        },
      },
    };
  }
  const manifest = {
    manifest_version: 3,
    name: "Threadshot",
    version,
    description: DESCRIPTION,
    homepage_url: SITE_ORIGIN,
    icons: icons(),
    action: { default_title: DEFAULT_TITLE, default_icon: icons() },
    permissions: ["activeTab", "scripting"],
  };
  if (browser === "firefox") {
    // Firefox runs MV3 background pages as event pages, not service workers.
    // scripting's MAIN world arrived in Firefox 128.
    return {
      ...manifest,
      background: { scripts: ["background.js"] },
      browser_specific_settings: {
        gecko: {
          id: FIREFOX_ID,
          strict_min_version: "128.0",
          data_collection_permissions: { required: ["none"] },
        },
      },
    };
  }
  return {
    ...manifest,
    background: { service_worker: "background.js" },
    minimum_chrome_version: "102",
  };
};

// The toolbar button runs the bookmark's own script in the page, so the request
// for a Reddit post's JSON is an ordinary same-origin load, as with the bookmark.
// Clicking the button lets the script open the editor window.
export const backgroundScript = (origin = SITE_ORIGIN): string =>
  `// Built by scripts/build-extensions.mjs from src/lib/bookmarklet.ts. Edit those, not this.
const api = globalThis.browser ?? globalThis.chrome;
const DEFAULT_TITLE = ${JSON.stringify(DEFAULT_TITLE)};
const ERROR_TITLE = ${JSON.stringify(ERROR_TITLE)};
const BADGE_CLEAR_MS = ${BADGE_CLEAR_MS};
const timers = new Map();

const safeAction = (method, details) => {
  const fn = api?.action?.[method];
  if (typeof fn !== "function") return;
  try {
    Promise.resolve(fn.call(api.action, details)).catch(() => {});
  } catch {
    // Ignore errors when the tab has already closed or the browser omits an API.
  }
};

const clearFeedback = (tabId) => {
  const timer = timers.get(tabId);
  if (timer !== undefined) {
    clearTimeout(timer);
    timers.delete(tabId);
  }
  safeAction("setBadgeText", { tabId, text: "" });
  safeAction("setTitle", { tabId, title: DEFAULT_TITLE });
};

const showError = (tabId) => {
  const existing = timers.get(tabId);
  if (existing !== undefined) clearTimeout(existing);
  safeAction("setBadgeText", { tabId, text: "!" });
  safeAction("setBadgeBackgroundColor", { tabId, color: "#dc2626" });
  safeAction("setTitle", { tabId, title: ERROR_TITLE });
  timers.set(tabId, setTimeout(() => clearFeedback(tabId), BADGE_CLEAR_MS));
};

api.action.onClicked.addListener(async (tab) => {
  if (!tab?.id) return;
  clearFeedback(tab.id);
  try {
    await api.scripting.executeScript({
      target: { tabId: tab.id },
      world: "MAIN",
      func: () => {
        ${bookmarkSource(origin, "the Threadshot button")}
      },
    });
  } catch (error) {
    console.error("Threadshot could not run on this page: " + error);
    showError(tab.id);
  }
});
`;

export const extensionFiles = (
  browser: string,
  version: string,
  iconFiles: Record<number, Uint8Array>
): ExtensionFile[] => {
  if (browser === "safari") {
    throw new Error("Use safariExtensionFiles() to build the Safari extension package.");
  }
  return [
    { name: "manifest.json", data: JSON.stringify(manifestFor(browser, version), null, 2) + "\n" },
    { name: "background.js", data: backgroundScript() },
    ...ICON_SIZES.map((size) => ({ name: `icons/icon-${size}.png`, data: iconFiles[size] })),
  ];
};

export const safariExtensionFiles = (
  version: string,
  {
    readme,
    installScript,
  }: {
    readme: string | Uint8Array;
    installScript: string | Uint8Array;
  },
  origin = SITE_ORIGIN
): ExtensionFile[] => [
  { name: "README.md", data: readme },
  { name: "background.js", data: backgroundScript(origin) },
  { name: "install.sh", data: installScript, executable: true },
  { name: "manifest.json", data: JSON.stringify(manifestFor("safari", version), null, 2) + "\n" },
];

const ensureTrailingNewline = (content: string) =>
  content.endsWith("\n") ? content : `${content}\n`;

const heredoc = (targetPath: string, delimiter: string, content: string): string => {
  const normalized = ensureTrailingNewline(content);
  if (normalized.split("\n").includes(delimiter)) {
    throw new Error(`Heredoc delimiter "${delimiter}" collided with ${targetPath}.`);
  }
  return `  cat <<'${delimiter}' > "${targetPath}"\n${normalized}${delimiter}`;
};

export const safariInstallerScript = ({
  version,
  installScript,
  origin = SITE_ORIGIN,
}: {
  version: string;
  installScript: string;
  origin?: string;
}): string => {
  const manifest = JSON.stringify(manifestFor("safari", version), null, 2) + "\n";
  const background = backgroundScript(origin);
  return `#!/bin/sh
# Installs the Threadshot Safari extension (v${version}):
#   curl -fsSL ${origin}/extension.sh | sh
# Unpacks the generated extension files into a temporary folder and runs
# install.sh. See extension/README.md.
set -eu

# Nothing runs until the last line, so a cut-off download can't run part of this.
main() {
  dir="$(mktemp -d)"
  trap 'rm -rf "$dir"' EXIT
${heredoc("$dir/background.js", "__THREADSHOT_BACKGROUND_JS__", background)}
${heredoc("$dir/manifest.json", "__THREADSHOT_MANIFEST_JSON__", manifest)}
${heredoc("$dir/install.sh", "__THREADSHOT_INSTALL_SH__", installScript)}
  chmod +x "$dir/install.sh"
  "$dir/install.sh"
}

main
`;
};

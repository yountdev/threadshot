// The Chrome, Edge and Firefox extensions, and the zips that carry them and the
// Safari extension. scripts/build-extensions.mjs writes them; this module only
// describes them, so the tests can check it.

import { crc32, deflateRawSync } from "node:zlib";

import { bookmarkSource } from "../src/lib/bookmarklet.ts";

export const SITE_ORIGIN = "https://threadshot.app";
export const BROWSERS = ["chrome", "edge", "firefox"];
export const ICON_SIZES = [16, 32, 48, 128];
export const FIREFOX_ID = "extension@threadshot.app";

const DESCRIPTION = "Sends the Reddit, X, Hacker News or Bluesky post you are reading to Threadshot.";

const icons = () =>
  Object.fromEntries(ICON_SIZES.map((size) => [String(size), `icons/icon-${size}.png`]));

/**
 * @param {string} browser one of BROWSERS
 * @param {string} version dotted numbers, such as 3.2.0
 */
export const manifestFor = (browser, version) => {
  if (!BROWSERS.includes(browser)) {
    throw new Error(`Unknown browser "${browser}".`);
  }
  const manifest = {
    manifest_version: 3,
    name: "Threadshot",
    version,
    description: DESCRIPTION,
    homepage_url: SITE_ORIGIN,
    icons: icons(),
    action: { default_title: "Send to Threadshot", default_icon: icons() },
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
export const backgroundScript = (origin = SITE_ORIGIN) => `// Built by scripts/build-extensions.mjs from src/lib/bookmarklet.ts. Edit those, not this.
const api = globalThis.browser ?? globalThis.chrome;

api.action.onClicked.addListener(async (tab) => {
  if (!tab?.id) return;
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
  }
});
`;

/**
 * The files of one browser's extension, as zip entries.
 * @param {string} browser
 * @param {string} version
 * @param {Record<number, Uint8Array>} iconFiles PNG bytes by size
 */
export const extensionFiles = (browser, version, iconFiles) => [
  { name: "manifest.json", data: JSON.stringify(manifestFor(browser, version), null, 2) + "\n" },
  { name: "background.js", data: backgroundScript() },
  ...ICON_SIZES.map((size) => ({ name: `icons/icon-${size}.png`, data: iconFiles[size] })),
];

/**
 * @param {string} browser
 * @param {string} version
 */
export const zipName = (browser, version) => `threadshot-${browser}-extension-v${version}.zip`;

/**
 * A plain zip archive. Dates are fixed so the same files give the same bytes.
 * @param {{ name: string, data: string | Uint8Array, executable?: boolean }[]} entries
 */
export const zip = (entries) => {
  const DOS_DATE = (0 << 9) | (1 << 5) | 1; // 1980-01-01
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const entry of entries) {
    const name = Buffer.from(entry.name, "utf8");
    const raw = Buffer.from(entry.data);
    const packed = deflateRawSync(raw, { level: 9 });
    const crc = crc32(raw);

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6); // UTF-8 names
    local.writeUInt16LE(8, 8); // deflate
    local.writeUInt16LE(0, 10);
    local.writeUInt16LE(DOS_DATE, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(packed.length, 18);
    local.writeUInt32LE(raw.length, 22);
    local.writeUInt16LE(name.length, 26);
    locals.push(local, name, packed);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE((3 << 8) | 20, 4); // made on Unix, so the mode below counts
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(8, 10);
    central.writeUInt16LE(0, 12);
    central.writeUInt16LE(DOS_DATE, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(packed.length, 20);
    central.writeUInt32LE(raw.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE(((entry.executable ? 0o100755 : 0o100644) << 16) >>> 0, 38);
    central.writeUInt32LE(offset, 42);
    centrals.push(central, name);

    offset += local.length + name.length + packed.length;
  }
  const directory = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, directory, end]);
};

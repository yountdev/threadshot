// The Chrome, Edge, Firefox and Safari extensions, and the zips that carry them.
// scripts/build-extensions.mjs writes them; this module only describes them, so
// the tests can check it.

import { crc32, deflateRawSync } from "node:zlib";

export {
  BADGE_CLEAR_MS,
  BROWSERS,
  DEFAULT_TITLE,
  ERROR_TITLE,
  FIREFOX_ID,
  ICON_SIZES,
  SITE_ORIGIN,
  backgroundScript,
  extensionFiles,
  manifestFor,
  safariExtensionFiles,
  safariInstallerScript,
} from "../src/lib/extensionSpec.ts";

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

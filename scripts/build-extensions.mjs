// Builds the browser extensions into build/extensions/:
//   threadshot-{chrome,edge,firefox,safari}-extension-v<version>.zip and an
//   unpacked folder for each.
//
//   npm run build:extensions               version counted from git, as the site's
//   npm run build:extensions -- 3.2.0      a version of your choosing

import { chmodSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";

import {
  BROWSERS,
  ICON_SIZES,
  extensionFiles,
  safariExtensionFiles,
  zip,
  zipName,
} from "./extensions.mjs";
import { versionAt } from "./version.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const out = join(root, "build", "extensions");

const version =
  process.argv[2] ??
  versionAt(execFileSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8" }).trim(), root);
if (!version || !/^\d+(\.\d+){0,3}$/.test(version)) {
  throw new Error(`Could not use "${version}" as the version. Pass one, such as 3.2.0.`);
}

const iconFiles = Object.fromEntries(
  ICON_SIZES.map((size) => [size, readFileSync(join(root, "browser-extension", "icons", `icon-${size}.png`))])
);

const safariAssets = {
  readme: readFileSync(join(root, "extension", "README.md")),
  installScript: readFileSync(join(root, "extension", "install.sh")),
};

rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });

for (const browser of BROWSERS) {
  const files =
    browser === "safari"
      ? safariExtensionFiles(version, safariAssets)
      : extensionFiles(browser, version, iconFiles);
  for (const file of files) {
    const path = join(out, browser, file.name);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, file.data);
    if (file.executable) {
      chmodSync(path, 0o755);
    }
  }
  const zipEntries =
    browser === "safari"
      ? files.map((file) => ({ ...file, name: `threadshot-safari-extension/${file.name}` }))
      : files;
  writeFileSync(join(out, zipName(browser, version)), zip(zipEntries));
}

console.log(`Extensions v${version} written to ${out}`);

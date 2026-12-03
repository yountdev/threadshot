// Builds the browser extensions into build/extensions/:
//   threadshot-{chrome,edge,firefox}-extension-v<version>.zip and an unpacked
//   folder for each, plus threadshot-safari-extension-v<version>.zip.
//
//   npm run build:extensions               version counted from git, as the site's
//   npm run build:extensions -- 3.2.0      a version of your choosing

import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";

import { BROWSERS, ICON_SIZES, extensionFiles, zip, zipName } from "./extensions.mjs";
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

rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });

for (const browser of BROWSERS) {
  const files = extensionFiles(browser, version, iconFiles);
  for (const file of files) {
    const path = join(out, browser, file.name);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, file.data);
  }
  writeFileSync(join(out, zipName(browser, version)), zip(files));
}

const SAFARI = ["README.md", "background.js", "install.sh", "manifest.json"];
writeFileSync(
  join(out, zipName("safari", version)),
  zip(
    SAFARI.map((name) => ({
      name: `threadshot-safari-extension/${name}`,
      data: readFileSync(join(root, "extension", name)),
      executable: name.endsWith(".sh"),
    }))
  )
);

console.log(`Extensions v${version} written to ${out}`);

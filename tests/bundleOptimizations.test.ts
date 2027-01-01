import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";

const walk = (dir: string): string[] => {
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...walk(full));
    } else {
      out.push(full);
    }
  }
  return out;
};

test("no source file imports from phosphor-svelte", () => {
  const offenders: string[] = [];
  for (const file of walk(path.resolve("src"))) {
    if (!/\.(svelte|ts|js|astro)$/.test(file)) {
      continue;
    }
    const content = fs.readFileSync(file, "utf8");
    if (content.includes("phosphor-svelte")) {
      offenders.push(path.relative(process.cwd(), file));
    }
  }
  assert.deepEqual(offenders, []);
});

test("editor.svelte.ts and capture.ts do not statically import modern-screenshot runtime code", () => {
  const editorSrc = fs.readFileSync(path.resolve("src/lib/editor.svelte.ts"), "utf8");
  assert.ok(
    !/^import\s+(?!type\b).*["']modern-screenshot["']/m.test(editorSrc),
    "editor.svelte.ts must not statically import modern-screenshot"
  );
  assert.ok(
    editorSrc.includes('import("modern-screenshot")'),
    "editor.svelte.ts should dynamically import modern-screenshot"
  );

  const captureSrc = fs.readFileSync(path.resolve("src/lib/capture.ts"), "utf8");
  assert.ok(
    !/^import\s+(?!type\b).*["']modern-screenshot["']/m.test(captureSrc),
    "capture.ts must only use type-only imports from modern-screenshot"
  );
});

test("SiteNav.svelte dynamically imports SignInSheet.svelte", () => {
  const siteNavSrc = fs.readFileSync(path.resolve("src/components/SiteNav.svelte"), "utf8");
  assert.ok(
    !/^import\s+.*SignInSheet/m.test(siteNavSrc),
    "SiteNav.svelte must not statically import SignInSheet.svelte"
  );
  assert.ok(
    siteNavSrc.includes('import("./account/SignInSheet.svelte")'),
    "SiteNav.svelte must dynamically import SignInSheet.svelte"
  );
});

test("Editor.svelte and redditData.ts do not statically import sample fixtures", () => {
  const sampleModules = [
    "sampleThread",
    "sampleXPost",
    "sampleHnThread",
    "sampleBskyThread",
    "sampleMastodonThread",
  ];
  for (const rel of ["src/components/Editor.svelte", "src/lib/redditData.ts"]) {
    const src = fs.readFileSync(path.resolve(rel), "utf8");
    for (const mod of sampleModules) {
      assert.ok(
        !new RegExp(`^import\\s+.*["'].*${mod}["']`, "m").test(src),
        `${rel} must not statically import ${mod}`
      );
    }
  }
});

test("local icon components in src/components/icons/ contain no multi-weight or duotone branches", () => {
  const iconFiles = walk(path.resolve("src/components/icons")).filter(
    (file) => file.endsWith(".svelte") && !file.endsWith("GifFrames.svelte")
  );
  assert.ok(iconFiles.length >= 30, `expected at least 30 local icon components, found ${iconFiles.length}`);
  for (const file of iconFiles) {
    const src = fs.readFileSync(file, "utf8");
    assert.ok(!src.includes("duotone"), `${file} must not contain duotone paths`);
    assert.ok(!src.includes("weight ==="), `${file} must be single-weight`);
  }
});

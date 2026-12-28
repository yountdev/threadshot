import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { crc32, zipFiles } from "../src/lib/zip.ts";

test("crc32 matches the standard check value", () => {
  assert.equal(crc32(new TextEncoder().encode("123456789")), 0xcbf43926);
});

test("zipFiles stores files that unzip unchanged", (context) => {
  const python = (() => {
    try {
      execFileSync("python3", ["--version"]);
      return true;
    } catch {
      return false;
    }
  })();
  const entries = [
    { name: "post-threadshot-1.png", data: new Uint8Array([137, 80, 78, 71, 1, 2, 3]) },
    { name: "post-threadshot-2.png", data: new Uint8Array(1000).fill(7) },
  ];
  const zip = zipFiles(entries, new Date(2026, 11, 16, 12, 30, 0));
  assert.equal(new DataView(zip.buffer).getUint32(0, true), 0x04034b50);
  if (!python) {
    context.skip("python3 is not installed");
    return;
  }
  const dir = mkdtempSync(join(tmpdir(), "zip-test-"));
  const file = join(dir, "out.zip");
  writeFileSync(file, zip);
  execFileSync("python3", ["-I", "-m", "zipfile", "-t", file]);
  execFileSync("python3", ["-I", "-m", "zipfile", "-e", file, dir]);
  for (const { name, data } of entries) {
    assert.deepEqual(new Uint8Array(readFileSync(join(dir, name))), data);
  }
});

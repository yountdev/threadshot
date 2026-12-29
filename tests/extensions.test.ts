import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { runInNewContext } from "node:vm";
import { inflateRawSync } from "node:zlib";

import {
  BROWSERS,
  FIREFOX_ID,
  ICON_SIZES,
  backgroundScript,
  extensionFiles,
  manifestFor,
  zip,
  zipName,
} from "../scripts/extensions.mjs";

const PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47]);
const icons = Object.fromEntries(ICON_SIZES.map((size) => [size, PNG]));

// Reads back what zip() wrote, from its central directory.
const unzip = (archive: Buffer) => {
  const end = archive.length - 22;
  assert.equal(archive.readUInt32LE(end), 0x06054b50);
  const count = archive.readUInt16LE(end + 10);
  let at = archive.readUInt32LE(end + 16);
  const files: Record<string, { data: Buffer; mode: number }> = {};
  for (let i = 0; i < count; i++) {
    assert.equal(archive.readUInt32LE(at), 0x02014b50);
    const size = archive.readUInt32LE(at + 20);
    const nameLength = archive.readUInt16LE(at + 28);
    const mode = archive.readUInt32LE(at + 38) >>> 16;
    const local = archive.readUInt32LE(at + 42);
    const name = archive.subarray(at + 46, at + 46 + nameLength).toString("utf8");
    const start = local + 30 + archive.readUInt16LE(local + 26);
    files[name] = { data: inflateRawSync(archive.subarray(start, start + size)), mode };
    at += 46 + nameLength;
  }
  return files;
};

test("Chrome and Edge use a service worker; Firefox an event page with its own id", () => {
  for (const browser of ["chrome", "edge"]) {
    const manifest = manifestFor(browser, "3.2.0");
    assert.equal(manifest.manifest_version, 3);
    assert.deepEqual(manifest.background, { service_worker: "background.js" });
    assert.equal("browser_specific_settings" in manifest, false);
  }
  const firefox = manifestFor("firefox", "3.2.0");
  assert.deepEqual(firefox.background, { scripts: ["background.js"] });
  assert.equal(firefox.browser_specific_settings.gecko.id, FIREFOX_ID);
  assert.equal(firefox.browser_specific_settings.gecko.strict_min_version, "128.0");
  assert.throws(() => manifestFor("opera", "1.0"));
});

test("the extensions ask only for the clicked tab", () => {
  for (const browser of BROWSERS) {
    const manifest = manifestFor(browser, "1.0") as Record<string, unknown>;
    assert.deepEqual(manifest.permissions, ["activeTab", "scripting"]);
    assert.equal("host_permissions" in manifest, false);
  }
});

// Runs the script the button injects, on a page at `href`.
const clickOn = (href: string) => {
  const opened: string[] = [];
  const alerts: string[] = [];
  let injected: (() => void) | undefined;
  const api = {
    action: { onClicked: { addListener: (listener: (tab: { id: number }) => void) => listener({ id: 1 }) } },
    scripting: {
      executeScript: async ({ func, world }: { func: () => void; world: string }) => {
        assert.equal(world, "MAIN");
        injected = func;
      },
    },
  };
  runInNewContext(backgroundScript(), { chrome: api, console });
  const location = new URL(href);
  const page = {
    location,
    alert: (message: string) => alerts.push(message),
    open: (url: string) => {
      opened.push(url);
      return {};
    },
  };
  runInNewContext(`(${String(injected)})()`, { ...page, window: page, URLSearchParams });
  return { opened, alerts };
};

test("the button opens the editor for posts on X, Bluesky and Hacker News", () => {
  assert.deepEqual(clickOn("https://x.com/jack/status/20").opened, ["https://threadshot.app/generate?x=20"]);
  assert.deepEqual(clickOn("https://bsky.app/profile/Jay.bsky.team/post/3abc").opened, [
    "https://threadshot.app/generate?bsky=jay.bsky.team%2F3abc",
  ]);
  assert.deepEqual(clickOn("https://news.ycombinator.com/item?id=8863").opened, [
    "https://threadshot.app/generate?hn=8863",
  ]);
});

test("off a post, the button says to click it, not a bookmark", () => {
  const { opened, alerts } = clickOn("https://x.com/home");
  assert.deepEqual(opened, []);
  assert.deepEqual(alerts, ["Open a post on X first, then click the Threadshot button again."]);
  assert.doesNotMatch(backgroundScript(), /this bookmark/);
});

const captureRedditUsers = async (script: string, globalKey: "chrome" | "browser") => {
  let injected: (() => void) | undefined;
  const api = {
    action: { onClicked: { addListener: (listener: (tab: { id: number }) => void) => listener({ id: 1 }) } },
    scripting: {
      executeScript: async ({ func, world }: { func: () => void; world: string }) => {
        assert.equal(world, "MAIN");
        injected = func;
      },
    },
  };
  runInNewContext(script, { [globalKey]: api, console });
  assert.ok(injected);

  const thread = [
    { kind: "Listing", data: { children: [{ kind: "t3", data: { author_fullname: "t2_valid" } }] } },
    {
      kind: "Listing",
      data: {
        children: [
          { kind: "t1", data: { author_fullname: "t2_amp" } },
          { kind: "t1", data: { author_fullname: "t2_empty" } },
          { kind: "t1", data: { author_fullname: "t2_http" } },
          { kind: "t1", data: { author_fullname: "t2_null" } },
        ],
      },
    },
  ];
  const accountData = {
    t2_valid: { profile_img: "https://styles.redditmedia.com/valid.png" },
    t2_amp: { icon_img: "https://styles.redditmedia.com/avatar.png?width=256&amp;s=abc" },
    t2_empty: { profile_img: "", icon_img: "" },
    t2_http: { profile_img: "http://styles.redditmedia.com/insecure.png" },
    t2_null: { profile_img: null, icon_img: null },
  };

  let resolveMessage!: (payload: { users: Record<string, string> }) => void;
  const posted = new Promise<{ users: Record<string, string> }>((resolve) => {
    resolveMessage = resolve;
  });
  const target = {
    postMessage: (message: { users: Record<string, string> }) => resolveMessage(message),
    close: () => {
      throw new Error("unexpected target.close()");
    },
  };
  const fetch = async (url: string) => ({
    ok: true,
    status: 200,
    json: async () => (url.startsWith("/api/user_data_by_account_ids.json") ? accountData : thread),
  });
  const location = new URL("https://www.reddit.com/r/woodworking/comments/abc123/test_post/");
  const page = {
    location,
    alert: (message: string) => {
      throw new Error(`unexpected alert: ${message}`);
    },
    open: () => target,
  };
  runInNewContext(`(${String(injected)})()`, {
    ...page,
    window: page,
    URLSearchParams,
    fetch,
    addEventListener: () => {},
    setInterval: () => 1,
    clearInterval: () => {},
    setTimeout: () => 1,
  });
  return { ...(await posted).users };
};

test("Reddit capture keeps only valid HTTPS avatars and unescapes &amp;", async () => {
  const expected = {
    t2_valid: "https://styles.redditmedia.com/valid.png",
    t2_amp: "https://styles.redditmedia.com/avatar.png?width=256&s=abc",
  };
  assert.deepEqual(await captureRedditUsers(backgroundScript(), "chrome"), expected);

  const safariScript = readFileSync(new URL("../extension/background.js", import.meta.url), "utf8");
  assert.deepEqual(await captureRedditUsers(safariScript, "browser"), expected);
});

test("each zip holds one extension at its root", () => {
  for (const browser of BROWSERS) {
    const files = unzip(zip(extensionFiles(browser, "3.2.0", icons)));
    assert.deepEqual(Object.keys(files).sort(), [
      "background.js",
      ...ICON_SIZES.map((size) => `icons/icon-${size}.png`),
      "manifest.json",
    ].sort());
    const manifest = JSON.parse(files["manifest.json"].data.toString("utf8"));
    assert.equal(manifest.version, "3.2.0");
    assert.equal(files["background.js"].data.toString("utf8"), backgroundScript());
    assert.equal(zipName(browser, "3.2.0"), `threadshot-${browser}-extension-v3.2.0.zip`);
  }
});

test("zip keeps a script executable", () => {
  const files = unzip(zip([
    { name: "a/install.sh", data: "#!/bin/sh\n", executable: true },
    { name: "a/README.md", data: "# Hi\n" },
  ]));
  assert.equal(files["a/install.sh"].mode, 0o100755);
  assert.equal(files["a/README.md"].mode, 0o100644);
  assert.equal(files["a/README.md"].data.toString(), "# Hi\n");
});

test("zip gives the same bytes for the same files", () => {
  const files = extensionFiles("firefox", "1.0", icons);
  assert.deepEqual(zip(files), zip(files));
});

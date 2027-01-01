import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { runInNewContext } from "node:vm";
import { inflateRawSync } from "node:zlib";

import {
  BADGE_CLEAR_MS,
  BROWSERS,
  DEFAULT_TITLE,
  ERROR_TITLE,
  FIREFOX_ID,
  ICON_SIZES,
  backgroundScript,
  extensionFiles,
  manifestFor,
  safariExtensionFiles,
  safariInstallerScript,
  zip,
  zipName,
} from "../scripts/extensions.mjs";

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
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

test("Chrome and Edge use a service worker; Firefox an event page; Safari MagicExtension fields", () => {
  for (const browser of ["chrome", "edge"]) {
    const manifest = manifestFor(browser, "3.2.0");
    assert.equal(manifest.manifest_version, 3);
    assert.deepEqual(manifest.background, { service_worker: "background.js" });
    assert.equal("browser_specific_settings" in manifest, false);
    assert.match(String(manifest.description), /Mastodon/);
  }
  const firefox = manifestFor("firefox", "3.2.0") as {
    background: unknown;
    description: string;
    browser_specific_settings: { gecko: { id: string; strict_min_version: string } };
  };
  assert.deepEqual(firefox.background, { scripts: ["background.js"] });
  assert.ok("browser_specific_settings" in firefox);
  assert.equal(firefox.browser_specific_settings.gecko.id, FIREFOX_ID);
  assert.equal(firefox.browser_specific_settings.gecko.strict_min_version, "128.0");
  assert.match(String(firefox.description), /Mastodon/);

  const safari = manifestFor("safari", "3.2.0") as {
    manifest_version: number;
    version: string;
    description: string;
    action: { default_title: string; icon_variants: unknown };
    icon_variants: unknown;
    background: unknown;
    browser_specific_settings: { safari: { prompt: string } };
  };
  assert.equal(safari.manifest_version, 3);
  assert.equal(safari.version, "3.2.0");
  assert.equal(safari.action.default_title, DEFAULT_TITLE);
  assert.deepEqual(safari.icon_variants, [{ any: "symbol:camera.fill" }]);
  assert.deepEqual(safari.action.icon_variants, [{ any: "symbol:camera.fill" }]);
  assert.deepEqual(safari.background, {
    preferred_environment: ["document"],
    scripts: ["background.js"],
    type: "module",
  });
  assert.match(safari.browser_specific_settings.safari.prompt, /camera/);
  assert.equal(safari.description, firefox.description);

  assert.throws(() => manifestFor("opera", "1.0"));
});

test("the extensions ask only for the clicked tab across all four browsers", () => {
  assert.deepEqual([...BROWSERS], ["chrome", "edge", "firefox", "safari"]);
  for (const browser of BROWSERS) {
    const manifest = manifestFor(browser, "1.0") as Record<string, unknown>;
    assert.deepEqual(manifest.permissions, ["activeTab", "scripting"]);
    assert.equal("host_permissions" in manifest, false);
  }
});

interface MockDocument {
  querySelector: (selector: string) => { getAttribute: (name: string) => string | null } | null;
}

const makeDoc = (signals: {
  mastodonRoot?: boolean;
  initialState?: boolean;
  activityLink?: boolean;
  generator?: string;
}): MockDocument => ({
  querySelector: (selector: string) => {
    if (selector.includes("#mastodon") && signals.mastodonRoot) {
      return { getAttribute: () => null };
    }
    if (selector.includes("script#initial-state") && signals.initialState) {
      return { getAttribute: () => null };
    }
    if (selector.includes("application/activity+json") && signals.activityLink) {
      return { getAttribute: () => null };
    }
    if (selector.includes('meta[name="generator"]') && signals.generator) {
      return { getAttribute: (name: string) => (name === "content" ? signals.generator! : null) };
    }
    return null;
  },
});

// Runs the script the button injects, on a page at `href`.
const clickOn = (href: string, doc?: MockDocument, useBrowserGlobal = false) => {
  const opened: string[] = [];
  const alerts: string[] = [];
  let injected: (() => void) | undefined;
  const api = {
    action: {
      onClicked: { addListener: (listener: (tab: { id: number }) => void) => listener({ id: 1 }) },
      setBadgeText: () => {},
      setBadgeBackgroundColor: () => {},
      setTitle: () => {},
    },
    scripting: {
      executeScript: async ({ func, world }: { func: () => void; world: string }) => {
        assert.equal(world, "MAIN");
        injected = func;
      },
    },
  };
  runInNewContext(backgroundScript(), {
    ...(useBrowserGlobal ? { browser: api } : { chrome: api }),
    console,
    setTimeout,
    clearTimeout,
  });
  const location = new URL(href);
  const page = {
    location,
    alert: (message: string) => alerts.push(message),
    open: (url: string) => {
      opened.push(url);
      return {};
    },
  };
  runInNewContext(`(${String(injected)})()`, {
    ...page,
    window: page,
    URL,
    URLSearchParams,
    ...(doc ? { document: doc } : {}),
  });
  return { opened, alerts };
};

test("the button opens the editor for posts on X, Bluesky and Hacker News (including Safari browser API)", () => {
  for (const useBrowserGlobal of [false, true]) {
    assert.deepEqual(clickOn("https://x.com/jack/status/20", undefined, useBrowserGlobal).opened, [
      "https://threadshot.app/generate?x=20",
    ]);
    assert.deepEqual(
      clickOn("https://bsky.app/profile/Jay.bsky.team/post/3abc", undefined, useBrowserGlobal).opened,
      ["https://threadshot.app/generate?bsky=jay.bsky.team%2F3abc"]
    );
    assert.deepEqual(
      clickOn("https://news.ycombinator.com/item?id=8863", undefined, useBrowserGlobal).opened,
      ["https://threadshot.app/generate?hn=8863"]
    );
  }
});

test("off a post, the button says to click it, not a bookmark", () => {
  const { opened, alerts } = clickOn("https://x.com/home");
  assert.deepEqual(opened, []);
  assert.deepEqual(alerts, ["Open a post on X first, then click the Threadshot button again."]);
  assert.doesNotMatch(backgroundScript(), /this bookmark/);
});

test("Mastodon and Fediverse post pages open the editor when verified by DOM signals", () => {
  const cases: Array<[string, MockDocument, string]> = [
    [
      "https://mastodon.social/@Gargron/117705421795665436",
      makeDoc({ mastodonRoot: true }),
      "https://threadshot.app/generate?mastodon=mastodon.social%2F117705421795665436",
    ],
    [
      "https://social.example.org/@alice@other.social/12345/",
      makeDoc({ initialState: true }),
      "https://threadshot.app/generate?mastodon=social.example.org%2F12345",
    ],
    [
      "https://fed.custom.dev/web/statuses/98765",
      makeDoc({ generator: "Mastodon 4.3.0" }),
      "https://threadshot.app/generate?mastodon=fed.custom.dev%2F98765",
    ],
    [
      "https://gts.custom.dev/@bob/statuses/01HABCDEF",
      makeDoc({ activityLink: true }),
      "https://threadshot.app/generate?mastodon=gts.custom.dev%2F01HABCDEF",
    ],
    [
      "https://pl.custom.dev/notice/AbC123",
      makeDoc({ generator: "Pleroma 2.6" }),
      "https://threadshot.app/generate?mastodon=pl.custom.dev%2FAbC123",
    ],
    [
      "https://custom.social/users/alice/statuses/42",
      makeDoc({ activityLink: true }),
      "https://threadshot.app/generate?mastodon=custom.social%2F42",
    ],
  ];
  for (const [href, doc, expected] of cases) {
    const result = clickOn(href, doc);
    assert.deepEqual(result.opened, [expected], href);
    assert.deepEqual(result.alerts, [], href);
  }
});

test("Mastodon non-post pages alert specifically for Mastodon", () => {
  const { opened, alerts } = clickOn(
    "https://social.custom.dev/@alice",
    makeDoc({ mastodonRoot: true })
  );
  assert.deepEqual(opened, []);
  assert.deepEqual(alerts, [
    "Open a post on Mastodon first, then click the Threadshot button again.",
  ]);
});

test("unrelated sites and non-public/non-HTTPS URLs are not treated as Mastodon posts", () => {
  const unrelated = clickOn("https://example.org/@alice/12345", makeDoc({}));
  assert.deepEqual(unrelated.opened, []);
  assert.deepEqual(unrelated.alerts, [
    "Open a post on Reddit, X, Hacker News, Bluesky or Mastodon first, then click the Threadshot button again.",
  ]);

  const doc = makeDoc({ mastodonRoot: true, activityLink: true, generator: "Mastodon 4.3" });
  for (const rejected of [
    "http://mastodon.social/@Gargron/123",
    "https://localhost/@alice/123",
    "https://127.0.0.1/@alice/123",
    "https://router.local/@alice/123",
    "https://mastodon.social:8443/@alice/123",
    "https://user:pass@mastodon.social/@alice/123",
    "https://threadshot.app/@alice/123",
  ]) {
    const result = clickOn(rejected, doc);
    assert.deepEqual(result.opened, [], rejected);
    assert.equal(result.alerts.length, 1, rejected);
    assert.match(result.alerts[0], /Reddit, X, Hacker News, Bluesky or Mastodon/, rejected);
  }
});

test("restricted pages show temporary tab-scoped badge and tooltip feedback", async () => {
  let clickListener: ((tab: { id: number }) => Promise<void>) | undefined;
  const calls: Array<{ method: string; details: Record<string, unknown> }> = [];
  const timeouts: Array<{ fn: () => void; ms: number; cleared: boolean }> = [];
  const errors: string[] = [];

  const api = {
    action: {
      onClicked: {
        addListener: (listener: (tab: { id: number }) => Promise<void>) => {
          clickListener = listener;
        },
      },
      setBadgeText: async (details: Record<string, unknown>) => {
        calls.push({ method: "setBadgeText", details: { ...details } });
      },
      setBadgeBackgroundColor: async (details: Record<string, unknown>) => {
        calls.push({ method: "setBadgeBackgroundColor", details: { ...details } });
      },
      setTitle: async (details: Record<string, unknown>) => {
        calls.push({ method: "setTitle", details: { ...details } });
      },
    },
    scripting: {
      executeScript: async () => {
        throw new Error("Cannot access a chrome:// URL");
      },
    },
  };

  runInNewContext(backgroundScript(), {
    chrome: api,
    console: { error: (message: string) => errors.push(message) },
    setTimeout: (fn: () => void, ms: number) => {
      const entry = { fn, ms, cleared: false };
      timeouts.push(entry);
      return entry;
    },
    clearTimeout: (entry: { cleared: boolean }) => {
      if (entry) entry.cleared = true;
    },
  });

  assert.ok(clickListener);
  await clickListener({ id: 42 });

  assert.equal(errors.length, 1);
  assert.match(errors[0], /chrome:\/\/ URL/);
  assert.deepEqual(calls, [
    { method: "setBadgeText", details: { tabId: 42, text: "" } },
    { method: "setTitle", details: { tabId: 42, title: DEFAULT_TITLE } },
    { method: "setBadgeText", details: { tabId: 42, text: "!" } },
    { method: "setBadgeBackgroundColor", details: { tabId: 42, color: "#dc2626" } },
    { method: "setTitle", details: { tabId: 42, title: ERROR_TITLE } },
  ]);
  assert.equal(timeouts.length, 1);
  assert.equal(timeouts[0].ms, BADGE_CLEAR_MS);

  // A second click resets the timer cleanly.
  await clickListener({ id: 42 });
  assert.equal(timeouts[0].cleared, true);
  assert.equal(timeouts.length, 2);
  assert.equal(timeouts[1].cleared, false);

  // When the 4-second timer fires, badge clears and default title is restored.
  calls.length = 0;
  timeouts[1].fn();
  assert.deepEqual(calls, [
    { method: "setBadgeText", details: { tabId: 42, text: "" } },
    { method: "setTitle", details: { tabId: 42, title: DEFAULT_TITLE } },
  ]);
});

test("badge feedback works without setBadgeBackgroundColor and ignores closed-tab errors", async () => {
  let clickListener: ((tab: { id: number }) => Promise<void>) | undefined;
  const calls: Array<{ method: string; details: Record<string, unknown> }> = [];
  const timeouts: Array<{ fn: () => void; ms: number }> = [];
  let tabClosed = false;

  const api = {
    action: {
      onClicked: {
        addListener: (listener: (tab: { id: number }) => Promise<void>) => {
          clickListener = listener;
        },
      },
      setBadgeText: async (details: Record<string, unknown>) => {
        if (tabClosed) throw new Error("No tab with id");
        calls.push({ method: "setBadgeText", details: { ...details } });
      },
      setTitle: async (details: Record<string, unknown>) => {
        if (tabClosed) throw new Error("No tab with id");
        calls.push({ method: "setTitle", details: { ...details } });
      },
    },
    scripting: {
      executeScript: async () => {
        throw new Error("Restricted page");
      },
    },
  };

  runInNewContext(backgroundScript(), {
    browser: api,
    console: { error: () => {} },
    setTimeout: (fn: () => void, ms: number) => {
      const entry = { fn, ms };
      timeouts.push(entry);
      return entry;
    },
    clearTimeout: () => {},
  });

  assert.ok(clickListener);
  await clickListener({ id: 7 });
  assert.deepEqual(calls, [
    { method: "setBadgeText", details: { tabId: 7, text: "" } },
    { method: "setTitle", details: { tabId: 7, title: DEFAULT_TITLE } },
    { method: "setBadgeText", details: { tabId: 7, text: "!" } },
    { method: "setTitle", details: { tabId: 7, title: ERROR_TITLE } },
  ]);

  // Simulate tab closed before 4-second cleanup timer fires.
  tabClosed = true;
  assert.doesNotThrow(() => timeouts[0].fn());
  await Promise.resolve();
});

const captureRedditUsers = async (script: string, globalKey: "chrome" | "browser") => {
  let injected: (() => void) | undefined;
  const api = {
    action: { onClicked: { addListener: (listener: (tab: { id: number; url?: string }) => void) => listener({ id: 1, url: "https://www.reddit.com/r/woodworking/comments/abc123/test_post/" }) } },
    scripting: {
      executeScript: async ({ func, world }: { func: () => void; world: string }) => {
        assert.equal(world, "MAIN");
        injected = func;
      },
    },
  };
  runInNewContext(script, { chrome: api, [globalKey]: api, console, URL, setTimeout, clearTimeout });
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

  const safariScript = safariExtensionFiles("3.2.0", {
    readme: readFileSync(join(REPO_ROOT, "extension", "README.md")),
    installScript: readFileSync(join(REPO_ROOT, "extension", "install.sh")),
  }).find((file) => file.name === "background.js")?.data;
  assert.ok(typeof safariScript === "string");
  assert.deepEqual(await captureRedditUsers(safariScript, "browser"), expected);
});

test("each Chrome, Edge, and Firefox zip holds one extension at its root", () => {
  for (const browser of ["chrome", "edge", "firefox"]) {
    const files = unzip(zip(extensionFiles(browser, "3.2.0", icons)));
    assert.deepEqual(
      Object.keys(files).sort(),
      ["background.js", ...ICON_SIZES.map((size) => `icons/icon-${size}.png`), "manifest.json"].sort()
    );
    const manifest = JSON.parse(files["manifest.json"].data.toString("utf8"));
    assert.equal(manifest.version, "3.2.0");
    assert.equal(files["background.js"].data.toString("utf8"), backgroundScript());
    assert.equal(zipName(browser, "3.2.0"), `threadshot-${browser}-extension-v3.2.0.zip`);
  }
});

test("Safari zip holds generated files under threadshot-safari-extension/ with executable install.sh", () => {
  const readme = readFileSync(join(REPO_ROOT, "extension", "README.md"));
  const installScript = readFileSync(join(REPO_ROOT, "extension", "install.sh"));
  const entries = safariExtensionFiles("3.85.0", { readme, installScript }).map((entry) => ({
    ...entry,
    name: `threadshot-safari-extension/${entry.name}`,
  }));
  const files = unzip(zip(entries));
  assert.deepEqual(
    Object.keys(files).sort(),
    [
      "threadshot-safari-extension/README.md",
      "threadshot-safari-extension/background.js",
      "threadshot-safari-extension/install.sh",
      "threadshot-safari-extension/manifest.json",
    ].sort()
  );
  assert.equal(files["threadshot-safari-extension/install.sh"].mode, 0o100755);
  assert.equal(files["threadshot-safari-extension/background.js"].mode, 0o100644);
  assert.equal(files["threadshot-safari-extension/manifest.json"].mode, 0o100644);
  assert.equal(files["threadshot-safari-extension/README.md"].mode, 0o100644);
  const manifest = JSON.parse(
    files["threadshot-safari-extension/manifest.json"].data.toString("utf8")
  );
  assert.equal(manifest.version, "3.85.0");
  assert.deepEqual(manifest.permissions, ["activeTab", "scripting"]);
  assert.equal(
    files["threadshot-safari-extension/background.js"].data.toString("utf8"),
    backgroundScript()
  );
  assert.equal(zipName("safari", "3.85.0"), "threadshot-safari-extension-v3.85.0.zip");
});

test("safariInstallerScript produces valid POSIX sh and embeds exact files", () => {
  const installScript = readFileSync(join(REPO_ROOT, "extension", "install.sh"), "utf8");
  const installer = safariInstallerScript({ version: "3.85.0", installScript });
  assert.doesNotMatch(installer, /archive\.tar\.gz/);
  assert.doesNotMatch(installer, /tar -xzf/);

  const workDir = mkdtempSync(join(tmpdir(), "threadshot-installer-test-"));
  try {
    const scriptPath = join(workDir, "extension.sh");
    writeFileSync(scriptPath, installer);
    execFileSync("sh", ["-n", scriptPath]);

    // Verify extraction by substituting a fake install.sh that copies extracted files out.
    const outDir = join(workDir, "extracted");
    mkdirSync(outDir);
    const probeInstaller = safariInstallerScript({
      version: "3.85.0",
      installScript: `#!/bin/sh\ncp "$(dirname "$0")/background.js" "$(dirname "$0")/manifest.json" "${outDir}/"\n`,
    });
    execFileSync("sh", ["-c", probeInstaller]);
    assert.equal(readFileSync(join(outDir, "background.js"), "utf8"), backgroundScript());
    assert.deepEqual(
      JSON.parse(readFileSync(join(outDir, "manifest.json"), "utf8")),
      manifestFor("safari", "3.85.0")
    );
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
});

test("extension/install.sh upgrades both background.js and manifest.json", () => {
  const workDir = mkdtempSync(join(tmpdir(), "threadshot-safari-upgrade-"));
  try {
    const fakeHome = join(workDir, "home");
    const magicDir = join(
      fakeHome,
      "Library/Containers/com.apple.Safari/Data/Library/Safari/MagicExtensions"
    );
    const installedDir = join(magicDir, "Threadshot-ABCD");
    const bundleDir = join(workDir, "bundle");
    mkdirSync(installedDir, { recursive: true });
    mkdirSync(bundleDir, { recursive: true });

    const installScript = readFileSync(join(REPO_ROOT, "extension", "install.sh"), "utf8");
    const newManifest = JSON.stringify(manifestFor("safari", "3.85.0"), null, 2) + "\n";
    const oldManifest = JSON.stringify(manifestFor("safari", "1.2"), null, 2) + "\n";
    const newBg = backgroundScript();

    writeFileSync(join(bundleDir, "install.sh"), installScript);
    chmodSync(join(bundleDir, "install.sh"), 0o755);
    writeFileSync(join(bundleDir, "background.js"), newBg);
    writeFileSync(join(bundleDir, "manifest.json"), newManifest);

    // Existing installation has up-to-date background.js but outdated manifest.json.
    writeFileSync(join(installedDir, "background.js"), newBg);
    writeFileSync(join(installedDir, "manifest.json"), oldManifest);

    const firstRun = execFileSync(join(bundleDir, "install.sh"), {
      env: { ...process.env, HOME: fakeHome },
      encoding: "utf8",
    });
    assert.match(firstRun, /Installed to/);
    assert.equal(readFileSync(join(installedDir, "manifest.json"), "utf8"), newManifest);
    assert.equal(readFileSync(join(installedDir, "background.js"), "utf8"), newBg);

    // Running again when both match reports up to date.
    const secondRun = execFileSync(join(bundleDir, "install.sh"), {
      env: { ...process.env, HOME: fakeHome },
      encoding: "utf8",
    });
    assert.match(secondRun, /Already up to date/);
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
});

test("zip keeps a script executable", () => {
  const files = unzip(
    zip([
      { name: "a/install.sh", data: "#!/bin/sh\n", executable: true },
      { name: "a/README.md", data: "# Hi\n" },
    ])
  );
  assert.equal(files["a/install.sh"].mode, 0o100755);
  assert.equal(files["a/README.md"].mode, 0o100644);
  assert.equal(files["a/README.md"].data.toString(), "# Hi\n");
});

test("zip gives the same bytes for the same files", () => {
  const files = extensionFiles("firefox", "1.0", icons);
  assert.deepEqual(zip(files), zip(files));
});

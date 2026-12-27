import assert from "node:assert/strict";
import { test } from "node:test";
import { runInNewContext } from "node:vm";

import {
  BOOKMARK_ACK,
  BOOKMARK_HANDOFF_TIMEOUT_MS,
  BOOKMARK_MESSAGE,
  bookmarkSource,
  bookmarkletHref,
  isRedditOrigin,
} from "../src/lib/bookmarklet.ts";

const APP_ORIGIN = "https://threadshot.app";

test("isRedditOrigin accepts apex and valid HTTPS subdomains and rejects others", () => {
  for (const origin of [
    "https://reddit.com",
    "https://www.reddit.com",
    "https://old.reddit.com",
    "https://sh.reddit.com",
    "https://new.reddit.com",
    "https://np.reddit.com",
    "https://m.reddit.com",
    "https://i.reddit.com",
    "https://de.reddit.com",
    "https://en-us.reddit.com",
  ]) {
    assert.equal(isRedditOrigin(origin), true, origin);
  }

  for (const origin of [
    "http://www.reddit.com",
    "http://reddit.com",
    "https://evilreddit.com",
    "https://reddit.com.evil.com",
    "https://www.reddit.com:8443",
    "https://www.reddit.com/",
    "https://a.b.reddit.com",
    "https://.reddit.com",
    "https://WWW.REDDIT.COM",
    "",
  ]) {
    assert.equal(isRedditOrigin(origin), false, origin);
  }
});

interface TimerEntry {
  fn: () => void;
  ms: number;
  cleared: boolean;
  kind: "interval" | "timeout";
}

const runRedditHandoff = async (href = "https://m.reddit.com/r/sveltejs/comments/abc123/test/") => {
  const alerts: string[] = [];
  const posted: Array<{ message: Record<string, unknown>; origin: string }> = [];
  const listeners = new Set<(event: Record<string, unknown>) => void>();
  const timers: TimerEntry[] = [];
  let openedUrl = "";
  let targetClosed = false;

  const target = {
    get closed() {
      return targetClosed;
    },
    close: () => {
      targetClosed = true;
    },
    postMessage: (message: Record<string, unknown>, origin: string) => {
      posted.push({ message, origin });
    },
  };

  const fetchMock = async (url: string) => {
    if (url.startsWith("/api/user_data_by_account_ids.json")) {
      return { ok: true, json: async () => ({}) };
    }
    return {
      ok: true,
      json: async () => [{ data: { children: [{ data: { title: "Hi" } }] } }, { data: { children: [] } }],
    };
  };

  const page = {
    location: new URL(href),
    alert: (message: string) => alerts.push(message),
    open: (url: string) => {
      openedUrl = url;
      return target;
    },
    fetch: fetchMock,
    URL,
    URLSearchParams,
    addEventListener: (type: string, fn: (event: Record<string, unknown>) => void) => {
      if (type === "message") listeners.add(fn);
    },
    removeEventListener: (type: string, fn: (event: Record<string, unknown>) => void) => {
      if (type === "message") listeners.delete(fn);
    },
    setInterval: (fn: () => void, ms: number) => {
      const entry: TimerEntry = { fn, ms, cleared: false, kind: "interval" };
      timers.push(entry);
      return entry;
    },
    clearInterval: (entry: TimerEntry) => {
      if (entry) entry.cleared = true;
    },
    setTimeout: (fn: () => void, ms: number) => {
      const entry: TimerEntry = { fn, ms, cleared: false, kind: "timeout" };
      timers.push(entry);
      return entry;
    },
    clearTimeout: (entry: TimerEntry) => {
      if (entry) entry.cleared = true;
    },
  };

  runInNewContext(bookmarkSource(APP_ORIGIN, "this bookmark"), { ...page, window: page });
  // Flush the fetch().then() microtask chain.
  for (let i = 0; i < 10; i++) await Promise.resolve();

  const nonce = new URL(openedUrl).searchParams.get("n");
  assert.ok(nonce);
  const interval = timers.find((entry) => entry.kind === "interval");
  const timeout = timers.find((entry) => entry.kind === "timeout");
  assert.ok(interval);
  assert.ok(timeout);

  return {
    nonce,
    alerts,
    posted,
    listeners,
    interval,
    timeout,
    setClosed: (value: boolean) => {
      targetClosed = value;
    },
    dispatchMessage: (event: Record<string, unknown>) => {
      for (const listener of [...listeners]) listener(event);
    },
  };
};

test("Reddit handoff stops only on nonce-verified BOOKMARK_ACK and cleans up listeners", async () => {
  const ctx = await runRedditHandoff();
  assert.equal(ctx.posted.length, 1);
  assert.equal(ctx.posted[0].message.type, BOOKMARK_MESSAGE);
  assert.equal(ctx.posted[0].message.nonce, ctx.nonce);
  assert.equal(ctx.posted[0].origin, APP_ORIGIN);
  assert.equal(ctx.listeners.size, 1);

  // Wrong origin, legacy string ACK, and mismatched nonce are ignored.
  ctx.dispatchMessage({ origin: "https://evil.example", data: { type: BOOKMARK_ACK, nonce: ctx.nonce } });
  ctx.dispatchMessage({ origin: APP_ORIGIN, data: BOOKMARK_ACK });
  ctx.dispatchMessage({ origin: APP_ORIGIN, data: { type: BOOKMARK_ACK, nonce: "wrong-nonce" } });
  assert.equal(ctx.interval.cleared, false);
  assert.equal(ctx.timeout.cleared, false);
  assert.equal(ctx.listeners.size, 1);

  // Matching origin + type + nonce stops retries and cleans up everything.
  ctx.dispatchMessage({ origin: APP_ORIGIN, data: { type: BOOKMARK_ACK, nonce: ctx.nonce } });
  assert.equal(ctx.interval.cleared, true);
  assert.equal(ctx.timeout.cleared, true);
  assert.equal(ctx.listeners.size, 0);
  assert.deepEqual(ctx.alerts, []);
});

test("Reddit handoff stops quietly when the editor window is closed", async () => {
  const ctx = await runRedditHandoff();
  assert.equal(ctx.posted.length, 1);

  ctx.setClosed(true);
  ctx.interval.fn();

  assert.equal(ctx.posted.length, 1);
  assert.equal(ctx.interval.cleared, true);
  assert.equal(ctx.timeout.cleared, true);
  assert.equal(ctx.listeners.size, 0);
  assert.deepEqual(ctx.alerts, []);
});

test("Reddit handoff alerts and cleans up when the 20-second timeout expires", async () => {
  const ctx = await runRedditHandoff();
  assert.equal(ctx.timeout.ms, BOOKMARK_HANDOFF_TIMEOUT_MS);

  ctx.timeout.fn();

  assert.equal(ctx.interval.cleared, true);
  assert.equal(ctx.timeout.cleared, true);
  assert.equal(ctx.listeners.size, 0);
  assert.deepEqual(ctx.alerts, [
    "Threadshot did not respond in time. Try clicking this bookmark again.",
  ]);
});

test("bookmarkletHref stays compact and starts with javascript:", () => {
  const href = bookmarkletHref(APP_ORIGIN);
  assert.ok(href.startsWith("javascript:"));
  assert.ok(href.length < 12_000, `Expected compact bookmarklet, got ${href.length} chars`);
});

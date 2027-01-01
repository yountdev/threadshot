import assert from "node:assert/strict";
import { test } from "node:test";
import { runInNewContext } from "node:vm";

import {
  BOOKMARK_ACK,
  BOOKMARK_HANDOFF_TIMEOUT_MS,
  BOOKMARK_MESSAGE,
  bookmarkSource,
  createBookmarkMessageHandler,
  sendBookmarkAck,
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

const REDDIT_ORIGIN = "https://www.reddit.com";

interface MockThread {
  id: string;
}

const isMockThread = (value: unknown): value is MockThread =>
  Boolean(value && typeof value === "object" && typeof (value as MockThread).id === "string");

const parseMockIcons = (value: unknown): Record<string, string> =>
  value && typeof value === "object" ? (value as Record<string, string>) : {};

interface AckCall {
  message: unknown;
  options?: WindowPostMessageOptions;
}

const createAckRecorder = () => {
  const calls: AckCall[] = [];
  const source = {
    postMessage: (message: unknown, options?: WindowPostMessageOptions) => {
      calls.push({ message, options });
    },
  };
  return { calls, source };
};

test("sendBookmarkAck posts nonce-verified object ACK followed by legacy string ACK", () => {
  const { calls, source } = createAckRecorder();

  sendBookmarkAck(source, REDDIT_ORIGIN, "nonce-123");

  assert.deepEqual(calls, [
    {
      message: { type: BOOKMARK_ACK, nonce: "nonce-123" },
      options: { targetOrigin: REDDIT_ORIGIN },
    },
    {
      message: BOOKMARK_ACK,
      options: { targetOrigin: REDDIT_ORIGIN },
    },
  ]);

  // No-ops cleanly when source is missing.
  assert.doesNotThrow(() => sendBookmarkAck(null, REDDIT_ORIGIN, "nonce-123"));
  assert.doesNotThrow(() => sendBookmarkAck(undefined, REDDIT_ORIGIN, "nonce-123"));
});

test("createBookmarkMessageHandler sends dual ACKs and ignores duplicate retries", () => {
  const received: Array<{ thread: MockThread; icons: Record<string, string> }> = [];
  const onMessage = createBookmarkMessageHandler({
    nonce: "nonce-abc",
    isThread: isMockThread,
    parseIcons: parseMockIcons,
    onThread: (thread, icons) => {
      received.push({ thread, icons });
    },
  });

  const first = createAckRecorder();
  const acceptedFirst = onMessage({
    origin: REDDIT_ORIGIN,
    source: first.source,
    data: {
      type: BOOKMARK_MESSAGE,
      nonce: "nonce-abc",
      data: { id: "post-1" },
      users: { t2_1: "https://example.com/a.png" },
    },
  });

  assert.equal(acceptedFirst, true);
  assert.deepEqual(received, [
    { thread: { id: "post-1" }, icons: { t2_1: "https://example.com/a.png" } },
  ]);
  assert.deepEqual(first.calls, [
    {
      message: { type: BOOKMARK_ACK, nonce: "nonce-abc" },
      options: { targetOrigin: REDDIT_ORIGIN },
    },
    {
      message: BOOKMARK_ACK,
      options: { targetOrigin: REDDIT_ORIGIN },
    },
  ]);

  // Duplicate retry with the same nonce re-sends both ACKs without reassigning thread/icons.
  const retry = createAckRecorder();
  const acceptedRetry = onMessage({
    origin: REDDIT_ORIGIN,
    source: retry.source,
    data: {
      type: BOOKMARK_MESSAGE,
      nonce: "nonce-abc",
      data: { id: "post-1-retry" },
      users: { t2_2: "https://example.com/b.png" },
    },
  });

  assert.equal(acceptedRetry, false);
  assert.equal(received.length, 1);
  assert.deepEqual(received[0], {
    thread: { id: "post-1" },
    icons: { t2_1: "https://example.com/a.png" },
  });
  assert.deepEqual(retry.calls, [
    {
      message: { type: BOOKMARK_ACK, nonce: "nonce-abc" },
      options: { targetOrigin: REDDIT_ORIGIN },
    },
    {
      message: BOOKMARK_ACK,
      options: { targetOrigin: REDDIT_ORIGIN },
    },
  ]);
});

test("createBookmarkMessageHandler rejects mismatched nonces, origins, types, and payloads before ACKing", () => {
  const received: MockThread[] = [];
  const onMessage = createBookmarkMessageHandler({
    nonce: "expected-nonce",
    isThread: isMockThread,
    parseIcons: parseMockIcons,
    onThread: (thread) => {
      received.push(thread);
    },
  });

  const invalidCases = [
    // Reused window with an older page sending a different nonce
    {
      origin: REDDIT_ORIGIN,
      data: { type: BOOKMARK_MESSAGE, nonce: "stale-nonce", data: { id: "1" } },
    },
    // Disallowed origin
    {
      origin: "https://evil.example",
      data: { type: BOOKMARK_MESSAGE, nonce: "expected-nonce", data: { id: "1" } },
    },
    // Wrong message type
    {
      origin: REDDIT_ORIGIN,
      data: { type: "other:message", nonce: "expected-nonce", data: { id: "1" } },
    },
    // Invalid thread payload
    {
      origin: REDDIT_ORIGIN,
      data: { type: BOOKMARK_MESSAGE, nonce: "expected-nonce", data: { notAnId: 123 } },
    },
    // Non-object message data
    {
      origin: REDDIT_ORIGIN,
      data: "raw-string",
    },
  ];

  for (const invalid of invalidCases) {
    const recorder = createAckRecorder();
    const accepted = onMessage({ ...invalid, source: recorder.source });
    assert.equal(accepted, false);
    assert.equal(recorder.calls.length, 0);
  }
  assert.equal(received.length, 0);

  // A valid message still succeeds after rejected messages.
  const validRecorder = createAckRecorder();
  const accepted = onMessage({
    origin: REDDIT_ORIGIN,
    source: validRecorder.source,
    data: { type: BOOKMARK_MESSAGE, nonce: "expected-nonce", data: { id: "valid" } },
  });
  assert.equal(accepted, true);
  assert.deepEqual(received, [{ id: "valid" }]);
  assert.equal(validRecorder.calls.length, 2);
});

interface TimerEntry {
  fn: () => void;
  ms: number;
  cleared: boolean;
  kind: "interval" | "timeout";
}

test("legacy bookmarklet client stops retrying on dual ACK and pre-ACK retries only assign once", async () => {
  const listeners = new Set<(event: Record<string, unknown>) => void>();
  const timers: TimerEntry[] = [];
  const posted: Array<{ message: unknown; origin: string }> = [];
  let openedUrl = "";

  const target = {
    close: () => {},
    postMessage: (message: unknown, origin: string) => {
      posted.push({ message, origin });
    },
  };

  const page = {
    location: new URL(`${REDDIT_ORIGIN}/r/sveltejs/comments/abc123/test/`),
    alert: () => {},
    open: (url: string) => {
      openedUrl = url;
      return target;
    },
    fetch: async (url: string) => {
      if (url.startsWith("/api/user_data_by_account_ids.json")) {
        return { ok: true, json: async () => ({}) };
      }
      return {
        ok: true,
        json: async () => [
          { data: { children: [{ data: { title: "Hi" } }] } },
          { data: { children: [] } },
        ],
      };
    },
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
  for (let i = 0; i < 10; i++) await Promise.resolve();

  const nonce = new URL(openedUrl).searchParams.get("n");
  assert.ok(nonce);
  const interval = timers.find((entry) => entry.kind === "interval");
  assert.ok(interval);
  assert.equal(interval.ms, 400);
  assert.equal(posted.length, 1);

  // Simulate a 400ms retry firing before the sender processes the first ACK.
  interval.fn();
  assert.equal(posted.length, 2);

  const assignments: unknown[] = [];
  const editorOnMessage = createBookmarkMessageHandler({
    nonce,
    isThread: (value): value is unknown[] => Array.isArray(value),
    parseIcons: parseMockIcons,
    onThread: (thread) => {
      assignments.push(thread);
    },
  });

  const pendingAcks: Array<{ message: unknown; targetOrigin?: string }> = [];
  const senderSource = {
    postMessage: (message: unknown, options?: WindowPostMessageOptions) => {
      pendingAcks.push({ message, targetOrigin: options?.targetOrigin });
    },
  };

  // Editor receives both the initial delivery and the in-flight retry.
  editorOnMessage({ origin: REDDIT_ORIGIN, source: senderSource, data: posted[0].message });
  editorOnMessage({ origin: REDDIT_ORIGIN, source: senderSource, data: posted[1].message });

  // Editor only assigned the thread once, but emitted dual ACKs for both deliveries.
  assert.equal(assignments.length, 1);
  assert.equal(pendingAcks.length, 4);
  assert.equal(interval.cleared, false);

  // Delivering the first ACK pair stops the legacy client's 400ms retry interval.
  for (const ack of pendingAcks.slice(0, 2)) {
    assert.equal(ack.targetOrigin, REDDIT_ORIGIN);
    for (const listener of [...listeners]) {
      listener({ origin: APP_ORIGIN, data: ack.message });
    }
  }
  assert.equal(interval.cleared, true);
});

test("PR #21 nonce-verifying client stops retrying on dual ACK and ignores string ACK", () => {
  const nonce = "pr21-nonce";
  let intervalCleared = false;
  let timeoutCleared = false;
  let listenerRemoved = false;

  const stop = () => {
    intervalCleared = true;
    timeoutCleared = true;
    listenerRemoved = true;
  };

  const onPr21Ack = (event: { origin: string; data: unknown }) => {
    const data =
      event.data && typeof event.data === "object"
        ? (event.data as Record<string, unknown>)
        : null;
    if (event.origin === APP_ORIGIN && data?.type === BOOKMARK_ACK && data.nonce === nonce) {
      stop();
    }
  };

  // String ACK alone does not stop the PR #21 client.
  onPr21Ack({ origin: APP_ORIGIN, data: BOOKMARK_ACK });
  assert.equal(intervalCleared, false);

  // Mismatched nonce object ACK does not stop the PR #21 client.
  onPr21Ack({ origin: APP_ORIGIN, data: { type: BOOKMARK_ACK, nonce: "other-nonce" } });
  assert.equal(intervalCleared, false);

  const assignments: MockThread[] = [];
  const editorOnMessage = createBookmarkMessageHandler({
    nonce,
    isThread: isMockThread,
    parseIcons: parseMockIcons,
    onThread: (thread) => {
      assignments.push(thread);
    },
  });

  const ackSource = {
    postMessage: (message: unknown, options?: WindowPostMessageOptions) => {
      assert.equal(options?.targetOrigin, REDDIT_ORIGIN);
      onPr21Ack({ origin: APP_ORIGIN, data: message });
    },
  };

  editorOnMessage({
    origin: REDDIT_ORIGIN,
    source: ackSource,
    data: { type: BOOKMARK_MESSAGE, nonce, data: { id: "pr21-thread" } },
  });

  assert.equal(assignments.length, 1);
  assert.equal(intervalCleared, true);
  assert.equal(timeoutCleared, true);
  assert.equal(listenerRemoved, true);
});

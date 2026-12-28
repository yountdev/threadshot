import assert from "node:assert/strict";
import { test } from "node:test";

import {
  ACCOUNT_DAILY_LIMIT,
  ANIMATED_QUOTA,
  checkQuota,
  EXPRESS_QUOTA,
  SITE_DAILY_LIMIT,
  type QuotaStore,
  visitorHash,
} from "../src/server/exportQuota.ts";

const memoryStore = (): QuotaStore & { data: Map<string, string>; puts: number } => {
  const data = new Map<string, string>();
  const store = {
    data,
    puts: 0,
    get: async (key: string) => data.get(key) ?? null,
    put: async (key: string, value: string) => {
      store.puts += 1;
      data.set(key, value);
    },
  };
  return store;
};

const now = new Date("2026-11-30T23:00:00Z");

test("an account gets their daily exports, then waits until midnight UTC", async () => {
  const store = memoryStore();
  for (let i = 0; i < ACCOUNT_DAILY_LIMIT; i++) {
    assert.deepEqual(await checkQuota(store, "a", { spend: true, now }), { available: true });
  }
  assert.deepEqual(await checkQuota(store, "a", { spend: true, now }), {
    available: false,
    reason: "account",
    retryAfter: 3600,
  });
  assert.deepEqual(await checkQuota(store, "b", { now }), { available: true });
});

test("checking without spending counts nothing", async () => {
  const store = memoryStore();
  await checkQuota(store, "a", { now });
  assert.equal(store.data.size, 0);
});

test("the site cap turns the feature off for everyone", async () => {
  const store = memoryStore();
  store.data.set("animated:2026-11-30", String(SITE_DAILY_LIMIT));
  assert.deepEqual(await checkQuota(store, "new", { now }), {
    available: false,
    reason: "site",
    retryAfter: 3600,
  });
  const tomorrow = new Date("2026-12-01T00:00:01Z");
  assert.deepEqual(await checkQuota(store, "new", { now: tomorrow }), { available: true });
});

test("per-IP counts are keyed by a hash, never the raw address", async () => {
  const store = memoryStore();
  await checkQuota(store, "a", { spend: true, now, visitor: "203.0.113.7" });
  const keys = [...store.data.keys()];
  assert.ok(keys.every((key) => !key.includes("203.0.113.7")));
  assert.ok(keys.includes(`animated:2026-11-30:ip:${await visitorHash("203.0.113.7")}`));
  assert.match(await visitorHash("203.0.113.7"), /^[0-9a-f]{32}$/);
});

test("Express Mode counts apart from animated exports", async () => {
  const store = memoryStore();
  for (let i = 0; i < EXPRESS_QUOTA.account; i++) {
    await checkQuota(store, "a", { spend: true, now, limits: EXPRESS_QUOTA });
  }
  assert.equal((await checkQuota(store, "a", { now, limits: EXPRESS_QUOTA })).available, false);
  assert.deepEqual(await checkQuota(store, "a", { now }), { available: true });
});

test("per-IP visitor cap refuses additional accounts on the same IP", async () => {
  const store = memoryStore();
  const sharedIp = "198.51.100.42";
  // Spread ANIMATED_QUOTA.visitor spends across distinct accounts so none hits the account cap.
  for (let i = 0; i < ANIMATED_QUOTA.visitor; i++) {
    assert.deepEqual(await checkQuota(store, `user-${i}`, { spend: true, now, visitor: sharedIp }), {
      available: true,
    });
  }
  const putsBefore = store.puts;
  assert.deepEqual(await checkQuota(store, "fresh-user", { spend: true, now, visitor: sharedIp }), {
    available: false,
    reason: "account",
    retryAfter: 3600,
  });
  assert.equal(store.puts, putsBefore);
  // A different IP is still allowed.
  assert.deepEqual(await checkQuota(store, "fresh-user", { now, visitor: "198.51.100.99" }), {
    available: true,
  });
});

test("untilTomorrow returns 1 second before midnight UTC and 86400 at exact midnight UTC", async () => {
  const store = memoryStore();
  store.data.set("animated:2026-11-30", String(SITE_DAILY_LIMIT));
  store.data.set("animated:2026-12-01", String(SITE_DAILY_LIMIT));

  assert.deepEqual(await checkQuota(store, "a", { now: new Date("2026-11-30T23:59:59Z") }), {
    available: false,
    reason: "site",
    retryAfter: 1,
  });
  assert.deepEqual(await checkQuota(store, "a", { now: new Date("2026-12-01T00:00:00Z") }), {
    available: false,
    reason: "site",
    retryAfter: 86400,
  });
});

test("corrupt non-numeric KV values are treated as zero", async () => {
  const store = memoryStore();
  const ip = "203.0.113.9";
  const ipKey = `animated:2026-11-30:ip:${await visitorHash(ip)}`;
  store.data.set("animated:2026-11-30", "abc");
  store.data.set("animated:2026-11-30:user:a", "NaN");
  store.data.set(ipKey, "not-a-number");

  assert.deepEqual(await checkQuota(store, "a", { spend: true, now, visitor: ip }), { available: true });
  assert.equal(store.data.get("animated:2026-11-30"), "1");
  assert.equal(store.data.get("animated:2026-11-30:user:a"), "1");
  assert.equal(store.data.get(ipKey), "1");
});

test("refused spend calls perform zero KV writes", async () => {
  const ip = "203.0.113.15";
  const ipKey = `animated:2026-11-30:ip:${await visitorHash(ip)}`;

  const siteFull = memoryStore();
  siteFull.data.set("animated:2026-11-30", String(SITE_DAILY_LIMIT));
  assert.equal((await checkQuota(siteFull, "a", { spend: true, now, visitor: ip })).available, false);
  assert.equal(siteFull.puts, 0);

  const accountFull = memoryStore();
  accountFull.data.set("animated:2026-11-30:user:a", String(ACCOUNT_DAILY_LIMIT));
  assert.equal((await checkQuota(accountFull, "a", { spend: true, now, visitor: ip })).available, false);
  assert.equal(accountFull.puts, 0);

  const visitorFull = memoryStore();
  visitorFull.data.set(ipKey, String(ANIMATED_QUOTA.visitor));
  assert.equal((await checkQuota(visitorFull, "a", { spend: true, now, visitor: ip })).available, false);
  assert.equal(visitorFull.puts, 0);
});

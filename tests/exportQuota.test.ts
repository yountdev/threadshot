import assert from "node:assert/strict";
import { test } from "node:test";

import {
  checkQuota,
  SITE_DAILY_LIMIT,
  ACCOUNT_DAILY_LIMIT,
  EXPRESS_QUOTA,
  type QuotaStore,
  visitorHash,
} from "../src/server/exportQuota.ts";

const memoryStore = (): QuotaStore & { data: Map<string, string> } => {
  const data = new Map<string, string>();
  return {
    data,
    get: async (key) => data.get(key) ?? null,
    put: async (key, value) => {
      data.set(key, value);
    },
  };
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

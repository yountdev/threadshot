import assert from "node:assert/strict";
import { test } from "node:test";

import { SHARE_UPLOAD_CONCURRENCY, uploadShareParts } from "../src/lib/shareUpload.ts";

const makeBlobs = (count: number) =>
  Array.from({ length: count }, (_, i) => new Blob([`part-${i + 1}`], { type: "image/png" }));

const delay = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException("Aborted", "AbortError"));
      return;
    }
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener(
      "abort",
      () => {
        clearTimeout(timer);
        reject(new DOMException("Aborted", "AbortError"));
      },
      { once: true }
    );
  });

test("single-part share skips the worker pool and uploads part 1 directly", async () => {
  const calls: Array<{ part: number; hasSignal: boolean }> = [];
  const result = await uploadShareParts(makeBlobs(1), async (_blob, part, signal) => {
    calls.push({ part, hasSignal: signal !== undefined });
    return `ok-${part}`;
  });

  assert.equal(result, "ok-1");
  assert.deepEqual(calls, [{ part: 1, hasSignal: false }]);
});

test("20-part share bounds concurrency to 4 for parts 2..20 and uploads part 1 strictly last", async () => {
  let inFlight = 0;
  let maxInFlight = 0;
  const completed: number[] = [];
  let part1StartedAfterAllOthers = false;

  const result = await uploadShareParts(makeBlobs(20), async (_blob, part, signal) => {
    if (part === 1) {
      part1StartedAfterAllOthers = completed.length === 19 && inFlight === 0;
    }
    inFlight++;
    maxInFlight = Math.max(maxInFlight, inFlight);
    await delay(10, signal);
    inFlight--;
    completed.push(part);
    return `done-${part}`;
  });

  assert.equal(result, "done-1");
  assert.equal(SHARE_UPLOAD_CONCURRENCY, 4);
  assert.equal(maxInFlight, 4, `expected max concurrency 4, got ${maxInFlight}`);
  assert.equal(completed.length, 20);
  assert.equal(completed.at(-1), 1, "part 1 must finish last");
  assert.ok(part1StartedAfterAllOthers, "part 1 must not start until parts 2..20 all resolve");
});

test("failure on part 3 aborts in-flight requests, skips remaining parts and part 1, and rejects with first error", async () => {
  const started: number[] = [];
  const abortedParts: number[] = [];
  const failure = Object.assign(new Error("Image blocked"), { status: 422 });

  await assert.rejects(
    () =>
      uploadShareParts(makeBlobs(10), async (_blob, part, signal) => {
        started.push(part);
        if (part === 3) {
          await delay(5, signal);
          throw failure;
        }
        try {
          await delay(60, signal);
        } catch (error) {
          if (signal?.aborted) {
            abortedParts.push(part);
          }
          throw error;
        }
        return `done-${part}`;
      }),
    (error) => error === failure
  );

  // Only the initial concurrency-4 batch (parts 2, 3, 4, 5) should have started.
  assert.deepEqual(started.toSorted((a, b) => a - b), [2, 3, 4, 5]);
  assert.ok(!started.includes(1), "part 1 must not be sent after a failure");
  assert.ok(!started.includes(6), "queued parts after failure must not start");
  assert.deepEqual(abortedParts.toSorted((a, b) => a - b), [2, 4, 5]);
});

test("20-part mocked-latency benchmark shows at least 3x speedup over sequential upload", async () => {
  const latencyMs = 15;
  const blobs = makeBlobs(20);

  // Sequential baseline (parts 2..20 then part 1).
  const seqStart = performance.now();
  for (let i = 1; i < blobs.length; i++) {
    await delay(latencyMs);
  }
  await delay(latencyMs);
  const seqDuration = performance.now() - seqStart;

  // Bounded concurrent pool (concurrency = 4 for parts 2..20, then part 1).
  const concStart = performance.now();
  await uploadShareParts(blobs, async (_blob, _part, signal) => {
    await delay(latencyMs, signal);
  });
  const concDuration = performance.now() - concStart;

  const speedup = seqDuration / concDuration;
  assert.ok(
    speedup >= 3,
    `expected >= 3x speedup (sequential=${seqDuration.toFixed(1)}ms, concurrent=${concDuration.toFixed(1)}ms, ratio=${speedup.toFixed(2)}x)`
  );
});

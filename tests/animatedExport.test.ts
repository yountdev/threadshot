import assert from "node:assert/strict";
import { test } from "node:test";

import {
  muxAudioSamples,
  openVideoWith,
  type AudioSampleLike,
} from "../src/lib/animatedExport.ts";

test("openVideoWith disposes input when getPrimaryVideoTrack throws", async () => {
  let disposed = 0;
  await assert.rejects(
    () =>
      openVideoWith("https://v.redd.it/corrupt.mp4", async () => ({
        getPrimaryVideoTrack: async () => {
          throw new Error("corrupt container");
        },
        getPrimaryAudioTrack: async () => null,
        dispose: () => {
          disposed++;
        },
      })),
    /corrupt container/
  );
  assert.equal(disposed, 1);
});

test("openVideoWith disposes input when video track is missing or cannot decode", async () => {
  let disposedMissing = 0;
  await assert.rejects(
    () =>
      openVideoWith("https://v.redd.it/empty.mp4", async () => ({
        getPrimaryVideoTrack: async () => null,
        getPrimaryAudioTrack: async () => null,
        dispose: () => {
          disposedMissing++;
        },
      })),
    /can't read this video/
  );
  assert.equal(disposedMissing, 1);

  let disposedUndecodable = 0;
  await assert.rejects(
    () =>
      openVideoWith("https://v.redd.it/unsupported.mp4", async () => ({
        getPrimaryVideoTrack: async () => ({ canDecode: async () => false }),
        getPrimaryAudioTrack: async () => null,
        dispose: () => {
          disposedUndecodable++;
        },
      })),
    /can't read this video/
  );
  assert.equal(disposedUndecodable, 1);
});

test("openVideoWith disposes input when audio track probing throws", async () => {
  let disposed = 0;
  await assert.rejects(
    () =>
      openVideoWith("https://v.redd.it/bad-audio.mp4", async () => ({
        getPrimaryVideoTrack: async () => ({ canDecode: async () => true }),
        getPrimaryAudioTrack: async () => {
          throw new Error("audio probe failed");
        },
        dispose: () => {
          disposed++;
        },
      })),
    /audio probe failed/
  );
  assert.equal(disposed, 1);
});

test("openVideoWith keeps input open on success and drops undecodable audio", async () => {
  let disposed = 0;
  const videoTrack = { canDecode: async () => true, id: "v1" };
  const audioTrack = { canDecode: async () => false, id: "a1" };
  const result = await openVideoWith("https://v.redd.it/ok.mp4", async () => ({
    getPrimaryVideoTrack: async () => videoTrack,
    getPrimaryAudioTrack: async () => audioTrack,
    dispose: () => {
      disposed++;
    },
  }));
  assert.equal(disposed, 0);
  assert.equal(result.track, videoTrack);
  assert.equal(result.audio, null);
});

test("muxAudioSamples shifts timestamps and closes every sample on success", async () => {
  const closed: number[] = [];
  const added: number[] = [];
  const makeSample = (id: number, timestamp: number): AudioSampleLike => ({
    timestamp,
    setTimestamp(next) {
      this.timestamp = next;
    },
    close() {
      closed.push(id);
    },
  });

  async function* stream() {
    yield makeSample(1, 1.5);
    yield makeSample(2, 2.0);
  }

  await muxAudioSamples(stream(), 1.0, async (sample) => {
    added.push(sample.timestamp);
  });

  assert.deepEqual(added, [0.5, 1.0]);
  assert.deepEqual(closed, [1, 2]);
});

test("muxAudioSamples closes the active audio sample in finally when add rejects", async () => {
  const closed: number[] = [];
  const makeSample = (id: number, timestamp: number): AudioSampleLike => ({
    timestamp,
    setTimestamp(next) {
      this.timestamp = next;
    },
    close() {
      closed.push(id);
    },
  });

  async function* stream() {
    yield makeSample(1, 1.0);
    yield makeSample(2, 1.5);
    yield makeSample(3, 2.0);
  }

  await assert.rejects(
    () =>
      muxAudioSamples(stream(), 1.0, async (sample) => {
        if (sample.timestamp === 0.5) {
          throw new Error("muxer failed");
        }
      }),
    /muxer failed/
  );

  // Sample 1 and the failing sample 2 must both be closed.
  assert.deepEqual(closed, [1, 2]);
});

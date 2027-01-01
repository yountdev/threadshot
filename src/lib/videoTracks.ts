import { rebaseTimestamp } from "./animated.ts";

interface Track {
  canDecode(): Promise<boolean>;
}

interface VideoInput<Video extends Track, Audio extends Track> {
  getPrimaryVideoTrack(): Promise<Video | null>;
  getPrimaryAudioTrack(): Promise<Audio | null>;
  dispose(): void;
}

export const probeVideo = async <Video extends Track, Audio extends Track>(
  input: VideoInput<Video, Audio>,
  withAudio = true
) => {
  try {
    const track = await input.getPrimaryVideoTrack();
    if (!track || !(await track.canDecode())) {
      throw new Error("This browser can't read this video.");
    }
    const audio = withAudio ? await input.getPrimaryAudioTrack() : null;
    return { track, audio: audio && (await audio.canDecode()) ? audio : null };
  } catch (error) {
    input.dispose();
    throw error;
  }
};

export interface AudioSampleLike {
  timestamp: number;
  setTimestamp(timestamp: number): void;
  close(): void;
}

export const muxAudioSamples = async <Sample extends AudioSampleLike>(
  samples: AsyncIterable<Sample>,
  start: number,
  add: (sample: Sample) => Promise<void>
) => {
  for await (const sample of samples) {
    try {
      const timestamp = rebaseTimestamp(sample.timestamp, start);
      if (timestamp !== null) {
        sample.setTimestamp(timestamp);
        await add(sample);
      }
    } finally {
      sample.close();
    }
  }
};

import gifenc from "gifenc";

const { applyPalette, GIFEncoder, quantize } = gifenc;
import {
  ALL_FORMATS,
  AudioSampleSink,
  AudioSampleSource,
  BlobSource,
  BufferTarget,
  CanvasSink,
  CanvasSource,
  canEncodeVideo,
  getFirstEncodableAudioCodec,
  Input,
  type InputAudioTrack,
  type InputVideoTrack,
  Mp4OutputFormat,
  Output,
  Quality,
} from "mediabunny";
import { domToCanvas } from "modern-screenshot";

import { fetchVideo } from "../components/thread/media/videoFrame.ts";
import {
  animatedSize,
  frameRate,
  isTooLong,
  maxSeconds,
  GIF_FRAME_MS,
  maskBounds,
  placeVideo,
  VIDEO_GIF_MAX_SECONDS,
  videoGifFrameMs,
  videoGifMaxWidth,
  type AnimatedKind,
  type Rect,
} from "./animated.ts";
import { captureOptions } from "./capture.ts";
import type { MediaCrop } from "./editorCore";

// The one video or GIF that plays in the export carries its source URL, how it
// fills its box, and its crop key, set by the media components.
const SELECTOR = "[data-video]";
const HIGH = new Quality("high");
const GIF_SAMPLE_FRAMES = 4;

interface Item {
  track: InputVideoTrack;
  audio: InputAudioTrack | null;
  start: number;
  duration: number;
  fit: "cover" | "contain";
  crop?: MediaCrop;
  background: string;
  bounds: Rect;
  mask: OffscreenCanvas;
  layer: OffscreenCanvas;
}

interface VideoTrackLike {
  canDecode(): Promise<boolean>;
}

interface VideoInputLike {
  getPrimaryVideoTrack(): Promise<VideoTrackLike | null>;
  getPrimaryAudioTrack(): Promise<VideoTrackLike | null>;
  dispose(): void;
}

const createVideoInput = async (url: string) =>
  new Input({
    source: new BlobSource(await fetchVideo(url)),
    formats: ALL_FORMATS,
  });

export const openVideoWith = async <TInput extends VideoInputLike>(
  url: string,
  createInput: (url: string) => Promise<TInput>
) => {
  const input = await createInput(url);
  try {
    const track = (await input.getPrimaryVideoTrack()) as NonNullable<
      Awaited<ReturnType<TInput["getPrimaryVideoTrack"]>>
    > | null;
    if (!track || !(await track.canDecode())) {
      throw new Error("This browser can't read this video.");
    }
    const audio = (await input.getPrimaryAudioTrack()) as NonNullable<
      Awaited<ReturnType<TInput["getPrimaryAudioTrack"]>>
    > | null;
    return { input, track, audio: audio && (await audio.canDecode()) ? audio : null };
  } catch (error) {
    input.dispose();
    throw error;
  }
};

export const openVideo = (url: string) => openVideoWith(url, createVideoInput);

// Renders the card with only the item showing, as a solid shape, so its box in
// the export, rounded corners and all, comes from the same layout as the card.
const renderMask = async (node: HTMLElement, element: HTMLElement, scale: number) => {
  const canvas = await domToCanvas(node, {
    ...captureOptions(node, scale, (cloned) => {
      if (cloned.matches(SELECTOR)) {
        cloned.style.visibility = "visible";
        cloned.style.background = "#000";
        cloned.style.filter = "brightness(0)";
      } else {
        cloned.style.visibility = "hidden";
      }
    }),
    backgroundColor: null,
  });
  const context = canvas.getContext("2d", { willReadFrequently: true });
  if (!context) {
    throw new Error("Can't draw the export in this browser.");
  }
  const { data } = context.getImageData(0, 0, canvas.width, canvas.height);
  const bounds = maskBounds((i) => data[i * 4 + 3], canvas.width, canvas.height);
  if (!bounds) {
    throw new Error("Can't find the GIF or video in the preview.");
  }
  const mask = new OffscreenCanvas(bounds.width, bounds.height);
  mask.getContext("2d")?.drawImage(canvas, -bounds.x, -bounds.y);
  return {
    bounds,
    mask,
    layer: new OffscreenCanvas(bounds.width, bounds.height),
    fit: element.dataset.videoFit === "contain" ? ("contain" as const) : ("cover" as const),
    background: getComputedStyle(element).backgroundColor,
  };
};

const drawItem = (
  context: OffscreenCanvasRenderingContext2D,
  item: Item,
  frame: HTMLCanvasElement | OffscreenCanvas | undefined
) => {
  if (!frame) {
    return;
  }
  const { bounds, layer } = item;
  const layerContext = layer.getContext("2d");
  if (!layerContext) {
    return;
  }
  layerContext.globalCompositeOperation = "source-over";
  layerContext.clearRect(0, 0, layer.width, layer.height);
  if (item.fit === "contain") {
    layerContext.fillStyle = item.background;
    layerContext.fillRect(0, 0, layer.width, layer.height);
  }
  const place = placeVideo(bounds, frame, item.fit, item.crop);
  layerContext.drawImage(frame, place.x, place.y, place.width, place.height);
  layerContext.globalCompositeOperation = "destination-in";
  layerContext.drawImage(item.mask, 0, 0);
  context.drawImage(layer, bounds.x, bounds.y);
};

const fitSize = async (
  kind: AnimatedKind,
  node: HTMLElement,
  fps: number,
  gifMaxWidth?: number
) => {
  const card = { width: node.offsetWidth, height: node.offsetHeight };
  const target = Number(node.dataset.exportWidth) || undefined;
  if (kind === "gif") {
    return animatedSize(kind, card, target, undefined, gifMaxWidth);
  }
  // Some encoders take less than 4096px a side, so step down until one fits.
  for (const side of [4096, 3072, 2048, 1920, 1280]) {
    const size = animatedSize(kind, card, target, side);
    if (await canEncodeVideo("avc", { ...size, frameRate: fps })) {
      return size;
    }
  }
  throw new Error("This browser can't make an MP4 this size. Try a smaller post.");
};

// The card with its one GIF or video playing, as long as the item itself.
// `fromVideo` makes a GIF from a short video, kept narrower.
export const exportAnimated = async (
  node: HTMLElement,
  kind: AnimatedKind,
  crops: Record<string, MediaCrop>,
  onProgress: (fraction: number) => void,
  fromVideo = false,
  longVideos = false
): Promise<Blob> => {
  const elements = node.querySelectorAll<HTMLElement>(SELECTOR);
  if (elements.length !== 1) {
    throw new Error("Show just one GIF or video to make an animated export.");
  }
  const [element] = elements;
  const { input, track, audio } = await openVideo(element.dataset.video ?? "");
  try {
    const start = await track.getFirstTimestamp();
    const duration = (await track.computeDuration()) - start;
    if (!Number.isFinite(duration) || duration <= 0) {
      throw new Error("Could not read this video's duration.");
    }
    if (isTooLong(kind, duration, fromVideo, longVideos)) {
      throw new Error(
        fromVideo
          ? `Only videos up to ${VIDEO_GIF_MAX_SECONDS} seconds can be saved as a GIF.`
          : `${kind === "gif" ? "GIFs" : "Videos"} over ${maxSeconds(kind, longVideos)} seconds can't be exported.`
      );
    }
    const { averagePacketRate } = await track.computePacketStats(60);
    const gifFrameMs = fromVideo ? videoGifFrameMs(duration) : GIF_FRAME_MS;
    const fps = frameRate(kind, [averagePacketRate], gifFrameMs);
    const frameCount = Math.max(1, Math.round(duration * fps));
    const size = await fitSize(
      kind,
      node,
      fps,
      fromVideo ? videoGifMaxWidth({ width: node.offsetWidth, height: node.offsetHeight }, frameCount) : undefined
    );

    const base = await domToCanvas(node, captureOptions(node, size.scale));
    const cropKey = element.dataset.videoCrop;
    const item: Item = {
      track,
      audio,
      start,
      duration,
      crop: cropKey ? crops[cropKey] : undefined,
      ...(await renderMask(node, element, size.scale)),
    };

    const canvas = new OffscreenCanvas(size.width, size.height);
    const context = canvas.getContext("2d", { willReadFrequently: kind === "gif" });
    if (!context) {
      throw new Error("Can't draw the export in this browser.");
    }
    const frames = new CanvasSink(track, { poolSize: 2 }).canvasesAtTimestamps(
      Array.from({ length: frameCount }, (_, i) => start + i / fps)
    );
    const nextFrame = async () => {
      const result = await frames.next();
      context.globalCompositeOperation = "source-over";
      context.drawImage(base, 0, 0);
      drawItem(context, item, result.done ? undefined : result.value?.canvas);
    };

    try {
      return kind === "gif"
        ? await encodeGif(canvas, context, item, frameCount, gifFrameMs, nextFrame, base, onProgress)
        : await encodeMp4(canvas, item, frameCount, fps, duration, nextFrame, onProgress);
    } finally {
      await frames.return?.();
    }
  } finally {
    input.dispose();
  }
};

const MAX_SAMPLE_SIDE = 320;

const encodeGif = async (
  canvas: OffscreenCanvas,
  context: OffscreenCanvasRenderingContext2D,
  item: Item,
  frameCount: number,
  frameMs: number,
  nextFrame: () => Promise<void>,
  base: HTMLCanvasElement,
  onProgress: (fraction: number) => void
) => {
  const { width, height } = canvas;
  // One palette for every frame keeps the card itself from flickering. It is
  // built from downscaled samples of the card and a few frames spread through the GIF.
  const sampleScale = Math.min(1, MAX_SAMPLE_SIDE / Math.max(width, height));
  const sampleWidth = Math.max(1, Math.round(width * sampleScale));
  const sampleHeight = Math.max(1, Math.round(height * sampleScale));
  const sample = new OffscreenCanvas(sampleWidth, sampleHeight);
  const sampleContext = sample.getContext("2d", { willReadFrequently: true });
  if (!sampleContext) {
    throw new Error("Can't draw the export in this browser.");
  }
  const frameBytes = sampleWidth * sampleHeight * 4;
  const sampleBytes = new Uint8Array(frameBytes * (GIF_SAMPLE_FRAMES + 1));
  sampleContext.clearRect(0, 0, sampleWidth, sampleHeight);
  sampleContext.drawImage(base, 0, 0, sampleWidth, sampleHeight);
  sampleBytes.set(sampleContext.getImageData(0, 0, sampleWidth, sampleHeight).data, 0);
  const sink = new CanvasSink(item.track);
  for (let i = 1; i <= GIF_SAMPLE_FRAMES; i++) {
    const time = item.start + (item.duration * (i - 1)) / GIF_SAMPLE_FRAMES;
    context.globalCompositeOperation = "source-over";
    context.drawImage(base, 0, 0);
    drawItem(context, item, (await sink.getCanvas(time))?.canvas);
    sampleContext.clearRect(0, 0, sampleWidth, sampleHeight);
    sampleContext.drawImage(canvas, 0, 0, sampleWidth, sampleHeight);
    sampleBytes.set(sampleContext.getImageData(0, 0, sampleWidth, sampleHeight).data, i * frameBytes);
  }
  const palette = quantize(sampleBytes, 256);

  const gif = GIFEncoder();
  for (let i = 0; i < frameCount; i++) {
    await nextFrame();
    const { data } = context.getImageData(0, 0, width, height);
    gif.writeFrame(applyPalette(data, palette), width, height, {
      palette: i === 0 ? palette : undefined,
      delay: frameMs,
    });
    onProgress((i + 1) / frameCount);
  }
  gif.finish();
  return new Blob([new Uint8Array(gif.bytes())], { type: "image/gif" });
};

export interface AudioSampleLike {
  timestamp: number;
  setTimestamp(timestamp: number): void;
  close(): void;
}

export const muxAudioSamples = async <TSample extends AudioSampleLike>(
  samples: AsyncIterable<TSample>,
  start: number,
  add: (sample: TSample) => Promise<void>
) => {
  for await (const sample of samples) {
    try {
      sample.setTimestamp(sample.timestamp - start);
      await add(sample);
    } finally {
      sample.close();
    }
  }
};

const encodeMp4 = async (
  canvas: OffscreenCanvas,
  item: Item,
  frameCount: number,
  fps: number,
  duration: number,
  nextFrame: () => Promise<void>,
  onProgress: (fraction: number) => void
) => {
  const output = new Output({
    format: new Mp4OutputFormat({ fastStart: "in-memory" }),
    target: new BufferTarget(),
  });
  const video = new CanvasSource(canvas, { codec: "avc", quality: HIGH });
  output.addVideoTrack(video, { frameRate: fps });

  let addAudio: (() => Promise<void>) | undefined;
  const track = item.audio;
  if (track) {
    const codec = await getFirstEncodableAudioCodec(["aac", "opus"], {
      numberOfChannels: await track.getNumberOfChannels(),
      sampleRate: await track.getSampleRate(),
    });
    if (codec) {
      const audio = new AudioSampleSource({ codec, quality: HIGH });
      output.addAudioTrack(audio);
      addAudio = async () => {
        const start = await track.getFirstTimestamp();
        await muxAudioSamples(
          new AudioSampleSink(track).samples(start, start + duration),
          start,
          (sample) => audio.add(sample)
        );
      };
    }
  }

  await output.start();
  const addVideo = async () => {
    for (let i = 0; i < frameCount; i++) {
      await nextFrame();
      await video.add(i / fps, 1 / fps);
      onProgress((i + 1) / frameCount);
    }
  };
  await Promise.all([addVideo(), addAudio?.()]);
  await output.finalize();
  const { buffer } = output.target;
  if (!buffer) {
    throw new Error("The video came out empty.");
  }
  return new Blob([buffer], { type: "video/mp4" });
};

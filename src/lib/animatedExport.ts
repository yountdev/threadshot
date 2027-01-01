import { applyPalette, GIFEncoder, quantize } from "gifenc";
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
import { fetchVideo } from "../components/thread/media/videoFrame";
import {
  animatedSize,
  blitRegionIndices,
  clampRect,
  frameRate,
  isTooLong,
  maxSeconds,
  GIF_FRAME_MS,
  maskBounds,
  placeVideo,
  rebaseTimestamp,
  VIDEO_GIF_MAX_SECONDS,
  videoGifFrameMs,
  videoGifMaxWidth,
  type AnimatedKind,
  type Rect,
} from "./animated";
import {
  resolveFontCssText,
  withCaptureSession,
  type CaptureDriver,
  type CaptureSession,
} from "./capture";
import type { MediaCrop } from "./editor.svelte";
import { fetchRedditAudio } from "./redditAudio";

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
  hasFrame: boolean;
}

export interface OpenVideoOptions {
  withAudio?: boolean;
  dashUrl?: string;
  hasAudio?: boolean;
  isGif?: boolean;
  audioTimeoutMs?: number;
}

export const openVideo = async (url: string, options: OpenVideoOptions = {}) => {
  const input = new Input({
    source: new BlobSource(await fetchVideo(url)),
    formats: ALL_FORMATS,
  });
  const track = await input.getPrimaryVideoTrack();
  if (!track || !(await track.canDecode())) {
    input.dispose();
    throw new Error("This browser can't read this video.");
  }

  let audioInput: Input | null = null;
  let audio: InputAudioTrack | null = null;
  if (options.withAudio !== false) {
    const embedded = await input.getPrimaryAudioTrack();
    if (embedded && (await embedded.canDecode())) {
      audio = embedded;
    } else {
      const audioBlob = await fetchRedditAudio(url, {
        dashUrl: options.dashUrl,
        hasAudio: options.hasAudio,
        isGif: options.isGif,
        timeoutMs: options.audioTimeoutMs,
      }).catch(() => null);
      if (audioBlob) {
        const separate = new Input({
          source: new BlobSource(audioBlob),
          formats: ALL_FORMATS,
        });
        try {
          const separateTrack = await separate.getPrimaryAudioTrack();
          if (separateTrack && (await separateTrack.canDecode())) {
            audioInput = separate;
            audio = separateTrack;
          } else {
            separate.dispose();
          }
        } catch {
          separate.dispose();
        }
      }
    }
  }
  return { input, audioInput, track, audio };
};

// Renders the card with only the item showing, as a solid shape, so its box in
// the export, rounded corners and all, comes from the same layout as the card.
const renderMask = async (
  node: HTMLElement,
  element: HTMLElement,
  scale: number,
  session: CaptureSession,
  fontCssText: string
) => {
  const canvas = await session.toCanvas(node, {
    scale,
    backgroundColor: null,
    fontCssText,
    onClone: (cloned) => {
      if (cloned.matches(SELECTOR)) {
        cloned.style.visibility = "visible";
        cloned.style.background = "#000";
        cloned.style.filter = "brightness(0)";
      } else {
        cloned.style.visibility = "hidden";
      }
    },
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

// Captures the base card and its video alpha mask in one shared context with
// the same cached filtered font CSS so hidden text preserves exact layout.
export const captureAnimatedLayers = (
  node: HTMLElement,
  element: HTMLElement,
  scale: number,
  driver?: CaptureDriver
) =>
  withCaptureSession(async (session) => {
    const fontCssText = await resolveFontCssText(node);
    const base = await session.toCanvas(node, { scale, fontCssText });
    const maskData = await renderMask(node, element, scale, session, fontCssText);
    return { base, maskData };
  }, driver);

const drawItem = (
  context: OffscreenCanvasRenderingContext2D,
  item: Item,
  frame: HTMLCanvasElement | OffscreenCanvas | undefined
) => {
  const { bounds, layer } = item;
  if (!frame) {
    if (item.hasFrame) {
      context.drawImage(layer, bounds.x, bounds.y);
    }
    return;
  }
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
  item.hasFrame = true;
  context.drawImage(layer, bounds.x, bounds.y);
};

const restoreBounds = (
  context: OffscreenCanvasRenderingContext2D,
  base: HTMLCanvasElement,
  bounds: Rect
) => {
  const { x, y, width, height } = clampRect(
    bounds,
    Math.min(context.canvas.width, base.width),
    Math.min(context.canvas.height, base.height)
  );
  if (width <= 0 || height <= 0) {
    return;
  }
  context.globalCompositeOperation = "source-over";
  context.drawImage(base, x, y, width, height, x, y, width, height);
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

export interface PreparedAnimatedExport {
  encode: (onProgress: (fraction: number) => void) => Promise<Blob>;
  dispose: () => void;
}

// Validates the media item, decode/encode support, duration limits, and export
// dimensions before quota is spent. Callers must always invoke `dispose()`.
export const prepareAnimatedExport = async (
  node: HTMLElement,
  kind: AnimatedKind,
  crops: Record<string, MediaCrop>,
  fromVideo = false,
  longVideos = false,
  audioTimeoutMs?: number
): Promise<PreparedAnimatedExport> => {
  const elements = node.querySelectorAll<HTMLElement>(SELECTOR);
  if (elements.length !== 1) {
    throw new Error("Show just one GIF or video to make an animated export.");
  }
  const [element] = elements;
  const hasAudioAttr = element.dataset.videoHasAudio;
  const { input, audioInput, track, audio } = await openVideo(element.dataset.video ?? "", {
    withAudio: kind === "mp4",
    dashUrl: element.dataset.videoDash,
    hasAudio: hasAudioAttr === "false" ? false : hasAudioAttr === "true" ? true : undefined,
    isGif: element.dataset.videoGif === "true",
    audioTimeoutMs,
  });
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
      kind === "gif"
        ? videoGifMaxWidth({ width: node.offsetWidth, height: node.offsetHeight }, frameCount)
        : undefined
    );

    let disposed = false;
    const dispose = () => {
      if (!disposed) {
        disposed = true;
        audioInput?.dispose();
        input.dispose();
      }
    };

    const encode = async (onProgress: (fraction: number) => void): Promise<Blob> => {
      try {
        const { base, maskData } = await captureAnimatedLayers(node, element, size.scale);
        const cropKey = element.dataset.videoCrop;
        const item: Item = {
          track,
          audio,
          start,
          duration,
          crop: cropKey ? crops[cropKey] : undefined,
          hasFrame: false,
          ...maskData,
        };

        const canvas = new OffscreenCanvas(size.width, size.height);
        const context = canvas.getContext("2d", { willReadFrequently: kind === "gif" });
        if (!context) {
          throw new Error("Can't draw the export in this browser.");
        }
        context.globalCompositeOperation = "source-over";
        context.drawImage(base, 0, 0);

        const frames = new CanvasSink(track, { poolSize: 2 }).canvasesAtTimestamps(
          Array.from({ length: frameCount }, (_, i) => start + i / fps)
        );
        const nextFrame = async () => {
          const result = await frames.next();
          restoreBounds(context, base, item.bounds);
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
        dispose();
      }
    };

    return { encode, dispose };
  } catch (error) {
    audioInput?.dispose();
    input.dispose();
    throw error;
  }
};

// The card with its one GIF or video playing, as long as the item itself.
// `fromVideo` makes a GIF from a short video, kept narrower.
export const exportAnimated = async (
  node: HTMLElement,
  kind: AnimatedKind,
  crops: Record<string, MediaCrop>,
  onProgress: (fraction: number) => void,
  fromVideo = false,
  longVideos = false,
  audioTimeoutMs?: number
): Promise<Blob> => {
  const prepared = await prepareAnimatedExport(node, kind, crops, fromVideo, longVideos, audioTimeoutMs);
  try {
    return await prepared.encode(onProgress);
  } finally {
    prepared.dispose();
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
    restoreBounds(context, base, item.bounds);
    drawItem(context, item, (await sink.getCanvas(time))?.canvas);
    sampleContext.clearRect(0, 0, sampleWidth, sampleHeight);
    sampleContext.drawImage(canvas, 0, 0, sampleWidth, sampleHeight);
    sampleBytes.set(sampleContext.getImageData(0, 0, sampleWidth, sampleHeight).data, i * frameBytes);
  }
  const palette = quantize(sampleBytes, 256);

  item.hasFrame = false;
  restoreBounds(context, base, item.bounds);
  const frameIndices = applyPalette(context.getImageData(0, 0, width, height).data, palette);
  const region = clampRect(item.bounds, width, height);

  const gif = GIFEncoder();
  for (let i = 0; i < frameCount; i++) {
    await nextFrame();
    if (region.width > 0 && region.height > 0) {
      const { data } = context.getImageData(region.x, region.y, region.width, region.height);
      blitRegionIndices(frameIndices, width, applyPalette(data, palette), region);
    }
    gif.writeFrame(frameIndices, width, height, {
      palette: i === 0 ? palette : undefined,
      delay: frameMs,
    });
    onProgress((i + 1) / frameCount);
  }
  gif.finish();
  return new Blob([gif.bytesView()], { type: "image/gif" });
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
        const first = await track.getFirstTimestamp();
        const start = Number.isFinite(first) ? first : 0;
        for await (const sample of new AudioSampleSink(track).samples(
          start,
          start + duration
        )) {
          try {
            const timestamp = rebaseTimestamp(sample.timestamp, start);
            if (timestamp === null) {
              continue;
            }
            sample.setTimestamp(timestamp);
            await audio.add(sample);
          } finally {
            sample.close();
          }
        }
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

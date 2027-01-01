<script lang="ts">
  import CaretLeft from "../icons/CaretLeft.svelte";
  import CaretRight from "../icons/CaretRight.svelte";
  import { untrack } from "svelte";

  import {
    cropKeyRect,
    cropPercent,
    cropPercentBounds,
    describeCrop,
    setCropPercent,
    type CropAxis,
  } from "../../lib/cropKeys";
  import { editor, type CropTarget } from "../../lib/editor.svelte";
  import NumberField from "../ui/NumberField.svelte";

  import { modalDialog } from "../../lib/focus";
  import {
    capture,
    isVideoUrl,
    loadVideo,
    releaseVideo,
    seek,
  } from "../thread/media/videoFrame";

  // The smallest crop, as a fraction of the picture's width or height.
  const MIN_SIZE = 0.05;
  const WHOLE = { x: 0, y: 0, width: 1, height: 1 };
  // How far the frame buttons step, in seconds.
  const FRAME_STEP = 1 / 30;

  type Rect = typeof WHOLE;
  type Edge = "top" | "right" | "bottom" | "left";

  let { target }: { target: CropTarget } = $props();
  const titleId = $props.id();
  const keysId = `${titleId}-keys`;

  // Changes stay in a draft until Done, so Cancel leaves the preview alone.
  // The dialog is rebuilt for each picture, so reading the target once is enough.
  let rect = $state<Rect>(
    untrack(() => {
      const saved = editor.mediaCrops[target.key];
      return saved
        ? { x: saved.x, y: saved.y, width: saved.width, height: saved.height }
        : { ...WHOLE };
    })
  );
  let picture = $state<HTMLDivElement>();
  let natural = $state({ width: 0, height: 0 });

  // A video shows its saved frame, or its thumbnail, until it is scrubbed.
  const video = untrack(() => (isVideoUrl(target.video) ? target.video : undefined));
  const savedFrame = untrack(() => editor.mediaFrames[target.key]);
  let still = $state(savedFrame?.src ?? untrack(() => target.src));
  let hasFrame = $state(Boolean(savedFrame));
  let isScrubbed = $state(false);
  let player = $state<HTMLVideoElement>();
  let videoStatus = $state<"loading" | "ready" | "failed">("loading");
  let duration = $state(0);
  let time = $state(savedFrame?.time ?? 0);
  let videoSrc = $state<string>();

  $effect(() => {
    if (!video) {
      return;
    }
    let loaded: string | undefined;
    let isClosed = false;
    loadVideo(video)
      .then((src) => {
        if (isClosed) {
          releaseVideo(src);
        } else {
          loaded = videoSrc = src;
        }
      })
      .catch(() => (videoStatus = "failed"));
    return () => {
      isClosed = true;
      if (loaded) {
        releaseVideo(loaded);
      }
    };
  });

  const formatTime = (seconds: number) =>
    `${Math.floor(seconds / 60)}:${(seconds % 60).toFixed(1).padStart(4, "0")}`;

  const showFrame = (seconds: number) => {
    time = clamp(seconds, 0, duration);
    player!.currentTime = time;
    natural = { width: player!.videoWidth, height: player!.videoHeight };
    isScrubbed = true;
  };

  const useThumbnail = () => {
    still = target.src;
    hasFrame = false;
    isScrubbed = false;
  };

  const pixels = $derived({
    width: Math.round(rect.width * natural.width),
    height: Math.round(rect.height * natural.height),
  });

  const clamp = (value: number, min: number, max: number) =>
    Math.min(max, Math.max(min, value));

  // Pointer positions as fractions of the picture shown in the dialog.
  const pointAt = (event: PointerEvent) => {
    const box = picture!.getBoundingClientRect();
    if (box.width <= 0 || box.height <= 0) {
      return { x: 0, y: 0 };
    }
    return {
      x: clamp((event.clientX - box.left) / box.width, 0, 1),
      y: clamp((event.clientY - box.top) / box.height, 0, 1),
    };
  };

  // Dragging inside the crop moves it, dragging a handle moves those edges,
  // and dragging anywhere else on the picture draws a new crop.
  let drag:
    | { kind: "move"; from: { x: number; y: number }; start: Rect }
    | { kind: "resize"; edges: Edge[]; start: Rect }
    | { kind: "draw"; anchor: { x: number; y: number } }
    | null = null;

  const begin = (event: PointerEvent, next: NonNullable<typeof drag>) => {
    event.stopPropagation();
    picture!.setPointerCapture(event.pointerId);
    drag = next;
  };

  const resize = (start: Rect, edges: Edge[], point: { x: number; y: number }) => {
    let { x: left, y: top } = start;
    let right = start.x + start.width;
    let bottom = start.y + start.height;
    if (edges.includes("left")) {
      left = Math.min(point.x, right - MIN_SIZE);
    }
    if (edges.includes("right")) {
      right = Math.max(point.x, left + MIN_SIZE);
    }
    if (edges.includes("top")) {
      top = Math.min(point.y, bottom - MIN_SIZE);
    }
    if (edges.includes("bottom")) {
      bottom = Math.max(point.y, top + MIN_SIZE);
    }
    return { x: left, y: top, width: right - left, height: bottom - top };
  };

  const onPointerMove = (event: PointerEvent) => {
    if (!drag) {
      return;
    }
    const point = pointAt(event);
    if (drag.kind === "move") {
      const { start, from } = drag;
      rect = {
        ...start,
        x: clamp(start.x + point.x - from.x, 0, 1 - start.width),
        y: clamp(start.y + point.y - from.y, 0, 1 - start.height),
      };
    } else if (drag.kind === "resize") {
      rect = resize(drag.start, drag.edges, point);
    } else {
      const { anchor } = drag;
      rect = {
        x: Math.min(anchor.x, point.x),
        y: Math.min(anchor.y, point.y),
        width: Math.abs(point.x - anchor.x),
        height: Math.abs(point.y - anchor.y),
      };
    }
  };

  // A tap that draws nothing would leave a crop too small to grab.
  const onPointerUp = () => {
    if (drag?.kind === "draw" && (rect.width < MIN_SIZE || rect.height < MIN_SIZE)) {
      rect = { ...WHOLE };
    }
    drag = null;
  };

  // Filled only by key presses, so dragging doesn't flood a screen reader.
  let announcement = $state("");

  const bounds = $derived(cropPercentBounds(rect, MIN_SIZE));

  const setAxis = (axis: CropAxis, percent: number) => {
    rect = setCropPercent(rect, axis, percent, MIN_SIZE);
    announcement = describeCrop(rect, natural);
  };

  const onCropKeydown = (event: KeyboardEvent) => {
    if (event.ctrlKey || event.metaKey) {
      return;
    }
    const next = cropKeyRect(
      rect,
      event.key,
      { shift: event.shiftKey, alt: event.altKey },
      MIN_SIZE
    );
    if (!next) {
      return;
    }
    event.preventDefault();
    rect = next;
    announcement = describeCrop(next, natural);
  };

  const handles: { edges: Edge[]; class: string; cursor: string }[] = [
    { edges: ["top", "left"], class: "top-0 left-0", cursor: "nwse-resize" },
    { edges: ["top", "right"], class: "top-0 left-full", cursor: "nesw-resize" },
    { edges: ["bottom", "left"], class: "top-full left-0", cursor: "nesw-resize" },
    { edges: ["bottom", "right"], class: "top-full left-full", cursor: "nwse-resize" },
    { edges: ["top"], class: "top-0 left-1/2", cursor: "ns-resize" },
    { edges: ["bottom"], class: "top-full left-1/2", cursor: "ns-resize" },
    { edges: ["left"], class: "top-1/2 left-0", cursor: "ew-resize" },
    { edges: ["right"], class: "top-1/2 left-full", cursor: "ew-resize" },
  ];

  let dialogEl = $state<HTMLDialogElement>();

  const close = () => {
    editor.cropping = null;
  };

  const requestClose = () => {
    if (dialogEl?.open) {
      dialogEl.close();
    } else {
      close();
    }
  };

  const pickFrame = async () => {
    if (isScrubbed && player) {
      if (player.seeking) {
        await seek(player, time);
      }
      try {
        editor.setFrame(target.key, { time, src: capture(player) });
      } catch {
        isScrubbed = false;
        videoStatus = "failed";
        return false;
      }
    } else if (!hasFrame) {
      editor.setFrame(target.key, null);
    }
    return true;
  };

  const done = async () => {
    if (!(await pickFrame())) {
      return;
    }
    editor.setCrop(target.key, {
      ...$state.snapshot(rect),
      aspect: pixels.height ? pixels.width / pixels.height : 1,
    });
    requestClose();
  };
</script>

<dialog
  bind:this={dialogEl}
  {@attach modalDialog()}
  class="panel m-auto w-[min(100%-2rem,560px)] max-w-none overscroll-contain p-4 backdrop:bg-black/60"
  aria-labelledby={titleId}
  onclose={close}
>
  <div class="flex flex-col gap-4">
    <h2 id={titleId} class="heading text-xl">{video ? "Crop and pick a frame" : "Crop picture"}</h2>
    <div class="flex justify-center bg-canvas p-3">
      <!-- Sized by the picture, so fractions of this box are fractions of it. -->
      <!-- svelte-ignore a11y_no_static_element_interactions -->
      <div
        bind:this={picture}
        class="relative cursor-crosshair touch-none select-none"
        onlostpointercapture={onPointerUp}
        onpointerdown={(event) =>
          begin(event, { kind: "draw", anchor: pointAt(event) })}
        onpointermove={onPointerMove}
        onpointerup={onPointerUp}
      >
        {#if videoSrc}
          <video
            bind:this={player}
            class={[
              "pointer-events-none max-h-[60dvh] max-w-full",
              isScrubbed ? "block" : "hidden",
            ]}
            crossorigin="anonymous"
            muted
            onerror={() => (videoStatus = "failed")}
            onloadeddata={(event) => {
              const { currentTarget } = event;
              duration = currentTarget.duration;
              currentTarget.currentTime = time;
              videoStatus = "ready";
            }}
            playsinline
            preload="auto"
            src={videoSrc}
          ></video>
        {/if}
        {#if !isScrubbed}
          <img
            class="pointer-events-none block max-h-[60dvh] max-w-full"
            alt=""
            draggable="false"
            onload={(event) => {
              const image = event.currentTarget as HTMLImageElement;
              natural = { width: image.naturalWidth, height: image.naturalHeight };
            }}
            src={still}
          />
        {/if}
        <div class="pointer-events-none absolute inset-0 overflow-hidden">
          <div
            class="absolute shadow-[0_0_0_9999px_rgb(0_0_0/0.6)]"
            style:left="{rect.x * 100}%"
            style:top="{rect.y * 100}%"
            style:width="{rect.width * 100}%"
            style:height="{rect.height * 100}%"
          ></div>
        </div>
        <!-- An application takes the arrow keys from screen readers, which is what moving the crop needs. -->
        <!-- svelte-ignore a11y_no_noninteractive_tabindex, a11y_no_noninteractive_element_interactions -->
        <div
          class="absolute cursor-move outline-2 outline-white focus-visible:outline-4 focus-visible:outline-offset-0 focus-visible:outline-accent"
          aria-describedby={keysId}
          aria-label="Crop box, {describeCrop(rect, natural)}"
          aria-roledescription="crop box"
          onkeydown={onCropKeydown}
          role="application"
          tabindex="0"
          style:left="{rect.x * 100}%"
          style:top="{rect.y * 100}%"
          style:width="{rect.width * 100}%"
          style:height="{rect.height * 100}%"
          onpointerdown={(event) => {
            // A crop of the whole picture can't move, so dragging draws instead.
            if (rect.width < 1 || rect.height < 1) {
              begin(event, {
                kind: "move",
                from: pointAt(event),
                start: { ...rect },
              });
            }
          }}
        >
          <!-- Thirds, to help line the crop up. -->
          <div
            class="pointer-events-none absolute inset-0 grid grid-cols-3 grid-rows-3 *:border-white/40 [&>:nth-child(-n+6)]:border-b [&>:not(:nth-child(3n))]:border-r"
          >
            {#each { length: 9 }, cell (cell)}
              <div></div>
            {/each}
          </div>
          {#each handles as handle (handle.edges.join())}
            <div
              class={[
                "absolute flex size-8 -translate-1/2 items-center justify-center",
                handle.class,
              ]}
              style:cursor={handle.cursor}
              onpointerdown={(event) =>
                begin(event, {
                  kind: "resize",
                  edges: handle.edges,
                  start: { ...rect },
                })}
              role="presentation"
            >
              <span class="size-3 rounded-full border-2 border-accent bg-white"></span>
            </div>
          {/each}
        </div>
      </div>
    </div>
    {#if video}
      <div class="flex flex-col gap-1">
        <div class="flex items-center gap-1">
          <button
            class="btn-icon"
            aria-label="Previous frame"
            disabled={videoStatus !== "ready"}
            onclick={() => showFrame(time - FRAME_STEP)}
            type="button"
          >
            <CaretLeft size={18} aria-hidden="true" />
          </button>
          <input
            class="min-w-0 flex-1 accent-accent"
            aria-label="Frame"
            disabled={videoStatus !== "ready"}
            max={duration}
            min="0"
            oninput={(event) => showFrame(event.currentTarget.valueAsNumber)}
            step={FRAME_STEP}
            type="range"
            value={time}
          />
          <button
            class="btn-icon"
            aria-label="Next frame"
            disabled={videoStatus !== "ready"}
            onclick={() => showFrame(time + FRAME_STEP)}
            type="button"
          >
            <CaretRight size={18} aria-hidden="true" />
          </button>
          <span class="w-12 shrink-0 text-right text-sm text-ink-2 tabular-nums">
            {formatTime(time)}
          </span>
        </div>
        <p class="flex justify-between gap-2 text-sm text-ink-2" aria-live="polite">
          <span>
            {#if videoStatus === "loading"}
              Loading the video…
            {:else if videoStatus === "failed"}
              The video didn't load, so only its thumbnail can be used.
            {:else}
              Slide to pick the frame shown.
            {/if}
          </span>
          {#if hasFrame || isScrubbed}
            <button class="link shrink-0" onclick={useThumbnail} type="button">
              Use thumbnail
            </button>
          {/if}
        </p>
      </div>
    {/if}
    <div class="grid grid-cols-1 gap-x-4 sm:grid-cols-2">
      <NumberField
        label="Left %"
        min={0}
        max={bounds.maxX}
        bind:value={() => cropPercent(rect.x), (value) => setAxis("x", value)}
      />
      <NumberField
        label="Top %"
        min={0}
        max={bounds.maxY}
        bind:value={() => cropPercent(rect.y), (value) => setAxis("y", value)}
      />
      <NumberField
        label="Width %"
        min={bounds.minSize}
        max={bounds.maxWidth}
        bind:value={() => cropPercent(rect.width), (value) => setAxis("width", value)}
      />
      <NumberField
        label="Height %"
        min={bounds.minSize}
        max={bounds.maxHeight}
        bind:value={() => cropPercent(rect.height), (value) => setAxis("height", value)}
      />
    </div>
    <p class="flex justify-between gap-2 text-sm text-ink-2">
      <span id={keysId}>
        Drag the corners or edges, draw a new crop, or use the percentage controls. With a
        keyboard, arrows move it, Shift+arrows resize it, and Alt takes bigger steps.
      </span>
      {#if natural.width}
        <span class="shrink-0 tabular-nums">{pixels.width} × {pixels.height}</span>
      {/if}
    </p>
    <span class="sr-only" aria-live="polite">{announcement}</span>
    <div class="grid grid-cols-3 gap-2">
      <button
        class="btn btn-secondary px-2"
        onclick={() => (rect = { ...WHOLE })}
        type="button"
      >
        Reset
      </button>
      <button class="btn btn-secondary px-2" onclick={requestClose} type="button">
        Cancel
      </button>
      <button class="btn btn-primary px-2" onclick={done} type="button">
        Done
      </button>
    </div>
  </div>
</dialog>

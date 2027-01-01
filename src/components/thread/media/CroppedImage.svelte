<script lang="ts">
  import { editor } from "../../../lib/editor.svelte";
  import { isVideoUrl } from "./videoFrame";

  // A picture filling its frame, cropped as chosen in the editor. The frame
  // takes its size from the class it is given. Tapping it in the preview opens
  // the crop, and for a video, picking the frame shown in place of src.
  let {
    src,
    alt,
    mediaKey,
    video,
    videoDash,
    videoHasAudio,
    videoIsGif,
    class: className = "",
  }: {
    src: string;
    alt: string;
    mediaKey?: string;
    video?: string;
    videoDash?: string;
    videoHasAudio?: boolean;
    videoIsGif?: boolean;
    class?: string;
  } = $props();

  const playsInExport = $derived(Boolean(mediaKey) && isVideoUrl(video));

  const crop = $derived(mediaKey ? editor.mediaCrops[mediaKey] : undefined);
  const shownSrc = $derived((mediaKey && editor.mediaFrames[mediaKey]?.src) || src);

  let frameWidth = $state(0);
  let frameHeight = $state(0);

  // The cropped part covers the frame, centered, the way object-cover would,
  // and the whole picture is laid out around it in percentages of the frame.
  // Only the frame's shape is needed, which zoom can't change: Safari counted
  // the preview's zoom twice in container units and drew the crop too small.
  const placement = $derived.by(() => {
    if (!crop) {
      return null;
    }
    const frameAspect = frameHeight ? frameWidth / frameHeight : crop.aspect;
    const partWidth = Math.max(1, crop.aspect / frameAspect);
    const partHeight = Math.max(1, frameAspect / crop.aspect);
    const percent = (value: number) => `${value * 100}%`;
    return {
      width: percent(partWidth / crop.width),
      height: percent(partHeight / crop.height),
      left: percent((1 - partWidth) / 2 - (partWidth * crop.x) / crop.width),
      top: percent((1 - partHeight) / 2 - (partHeight * crop.y) / crop.height),
    };
  });

  const cropAction = $derived(
    playsInExport ? "Crop or pick a frame" : "Crop this picture"
  );
  const cropLabel = $derived(alt ? `${cropAction}: ${alt}` : cropAction);

  const openCrop = () => {
    if (mediaKey) {
      editor.openCrop(mediaKey, src, video);
    }
  };
</script>

{#if mediaKey}
  <div
    class={["relative cursor-pointer overflow-hidden", className]}
    aria-label={cropLabel}
    bind:clientWidth={frameWidth}
    bind:clientHeight={frameHeight}
    data-keep-size
    data-video={playsInExport ? video : undefined}
    data-video-crop={playsInExport ? mediaKey : undefined}
    data-video-dash={playsInExport ? videoDash : undefined}
    data-video-gif={playsInExport && videoIsGif ? "true" : undefined}
    data-video-has-audio={playsInExport && videoHasAudio !== undefined ? String(videoHasAudio) : undefined}
    onclick={openCrop}
    onkeydown={(event) => {
      if (event.key === "Enter" || event.key === " ") {
        event.preventDefault();
        openCrop();
      }
    }}
    role="button"
    tabindex="0"
    title={cropAction}
  >
    {@render picture("")}
  </div>
{:else}
  <div class={["relative overflow-hidden", className]} data-keep-size>
    {@render picture(alt)}
  </div>
{/if}

{#snippet picture(imgAlt: string)}
  {#if placement}
    <img
      class="absolute max-w-none"
      style:width={placement.width}
      style:height={placement.height}
      style:left={placement.left}
      style:top={placement.top}
      alt={imgAlt}
      draggable="false"
      src={shownSrc}
    />
  {:else}
    <img class="size-full object-cover" alt={imgAlt} draggable="false" src={shownSrc} />
  {/if}
{/snippet}

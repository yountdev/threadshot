<script lang="ts">
  import CaretLeft from "../icons/CaretLeft.svelte";
  import CaretRight from "../icons/CaretRight.svelte";
  import Export from "../icons/Export.svelte";

  import { editor } from "../../lib/editor.svelte";
  import {
    clampSlideIndex,
    createCarouselScrollController,
    slideIndexFromScroll,
  } from "../../lib/exportCarousel";
  import { canShareFile } from "../../lib/exportFile";
  import { modalDialog } from "../../lib/focus";
  import AltText from "./AltText.svelte";

  let dialogEl = $state<HTMLDialogElement>();

  const isVideo = $derived(editor.exported?.files[0].type.startsWith("video/") ?? false);
  const count = $derived(editor.exported?.files.length ?? 0);

  let track = $state<HTMLDivElement | null>(null);
  let currentIndex = $state(0);
  const scrollGuard = createCarouselScrollController();

  $effect(() => {
    void editor.exported;
    currentIndex = 0;
    scrollGuard.reset();
    return () => {
      scrollGuard.reset();
    };
  });

  const syncIndexFromScroll = () => {
    if (!track || count < 2) {
      return;
    }
    const first = track.children[0] as HTMLElement | undefined;
    const second = track.children[1] as HTMLElement | undefined;
    const step = first && second ? second.offsetLeft - first.offsetLeft : track.clientWidth;
    const next = slideIndexFromScroll(track.scrollLeft, step, count);
    if (next !== null) {
      currentIndex = next;
    }
  };

  const goTo = (nextIndex: number) => {
    if (count < 2) {
      return;
    }
    const clamped = clampSlideIndex(nextIndex, count);
    currentIndex = clamped;
    const target = track?.children[clamped] as HTMLElement | undefined;
    if (track && target) {
      const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      const behavior: ScrollBehavior = reducedMotion ? "auto" : "smooth";
      scrollGuard.startProgrammaticScroll(track.scrollLeft, target.offsetLeft, behavior);
      track.scrollTo({
        left: target.offsetLeft,
        behavior,
      });
    } else {
      scrollGuard.reset();
    }
  };

  const handleScroll = () => {
    if (!track || count < 2) {
      return;
    }
    if (!scrollGuard.shouldSyncOnScroll(track.scrollLeft)) {
      return;
    }
    syncIndexFromScroll();
  };

  const handleScrollEnd = () => {
    if (!scrollGuard.finishProgrammaticScroll()) {
      return;
    }
    syncIndexFromScroll();
  };

  const handleTrackKeydown = (event: KeyboardEvent) => {
    if (event.key === "ArrowLeft") {
      event.preventDefault();
      goTo(currentIndex - 1);
    } else if (event.key === "ArrowRight") {
      event.preventDefault();
      goTo(currentIndex + 1);
    } else if (event.key === "Home") {
      event.preventDefault();
      goTo(0);
    } else if (event.key === "End") {
      event.preventDefault();
      goTo(count - 1);
    }
  };


  const requestClose = () => {
    if (dialogEl?.open) {
      dialogEl.close();
    } else {
      editor.closeExported();
    }
  };
</script>

{#if editor.exported}
  <dialog
    bind:this={dialogEl}
    {@attach modalDialog()}
    class="m-0 h-dvh max-h-none w-dvw max-w-none overscroll-contain bg-white p-4"
    aria-label={isVideo ? "Your video" : count > 1 ? "Your images" : "Your image"}
    onclose={editor.closeExported}
  >
    <div class="mx-auto flex h-full max-w-md flex-col gap-3">
      {#if isVideo}
        <video
          class="min-h-0 flex-1 object-contain"
          autoplay
          controls
          loop
          muted
          playsinline
          src={editor.exported.urls[0]}
          aria-label={editor.alt?.text || undefined}
        ></video>
      {:else if count > 1}
        <!-- A split post's parts, side by side, navigable by touch, pointer, or keyboard. -->
        <!-- svelte-ignore a11y_no_noninteractive_tabindex, a11y_no_noninteractive_element_interactions -->
        <div
          bind:this={track}
          class="relative flex min-h-0 flex-1 snap-x snap-mandatory gap-3 overflow-x-auto"
          aria-label="Exported images"
          onkeydown={handleTrackKeydown}
          onscroll={handleScroll}
          onscrollend={handleScrollEnd}
          role="region"
          tabindex="0"
        >
          {#each editor.exported.urls as url, index (url)}
            <img
              class="h-full w-full shrink-0 snap-center object-contain"
              alt={`${editor.alt?.text || "Your thread"} (part ${index + 1} of ${count})`}
              src={url}
            />
          {/each}
        </div>
        <div class="flex items-center justify-between gap-2">
          <button
            class="btn btn-secondary btn-sm"
            aria-label="Previous image"
            disabled={currentIndex <= 0}
            onclick={() => goTo(currentIndex - 1)}
            type="button"
          >
            <CaretLeft size={16} aria-hidden="true" />
            Previous
          </button>
          <p class="text-sm font-medium text-ink-2 tabular-nums" aria-live="polite">
            Image {currentIndex + 1} of {count}
          </p>
          <button
            class="btn btn-secondary btn-sm"
            aria-label="Next image"
            disabled={currentIndex >= count - 1}
            onclick={() => goTo(currentIndex + 1)}
            type="button"
          >
            Next
            <CaretRight size={16} aria-hidden="true" />
          </button>
        </div>
        <p class="text-center text-sm text-ink-2">
          Browse all {count} images. Press and hold each one to save it.
        </p>
      {:else}
        <img
          class="min-h-0 flex-1 object-contain"
          alt={editor.alt?.text || "Your thread"}
          src={editor.exported.urls[0]}
        />
        <p class="text-center text-sm text-ink-2">
          Press and hold the image to save it.
        </p>
      {/if}
      {#if editor.alt}
        <AltText text={editor.alt.text} />
      {/if}
      {#if canShareFile(...editor.exported.files)}
        <button class="btn btn-primary" onclick={editor.shareExported} type="button">
          <Export size={20} aria-hidden="true" />
          {isVideo ? "Share video" : count > 1 ? `Share ${count} images` : "Share image"}
        </button>
      {/if}
      <button class="btn btn-secondary" onclick={requestClose} type="button">
        Close
      </button>
    </div>
  </dialog>
{/if}

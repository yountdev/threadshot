<script lang="ts">
  import Export from "phosphor-svelte/lib/Export";

  import { editor } from "../../lib/editor.svelte";
  import { canShareFile } from "../../lib/exportFile";
  import { modalDialog } from "../../lib/focus";
  import AltText from "./AltText.svelte";

  let dialogEl = $state<HTMLDialogElement>();

  const isVideo = $derived(editor.exported?.files[0].type.startsWith("video/") ?? false);
  const count = $derived(editor.exported?.files.length ?? 0);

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
        <!-- A split post's parts, side by side, swiped like the carousel they make. -->
        <div class="flex min-h-0 flex-1 snap-x snap-mandatory gap-3 overflow-x-auto">
          {#each editor.exported.urls as url, index (url)}
            <img
              class="h-full w-full shrink-0 snap-center object-contain"
              alt={`${editor.alt?.text || "Your thread"} (part ${index + 1} of ${count})`}
              src={url}
            />
          {/each}
        </div>
        <p class="text-center text-sm text-ink-2">
          Swipe through all {count} images. Press and hold each one to save it.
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
          <Export size={20} weight="bold" aria-hidden="true" />
          {isVideo ? "Share video" : count > 1 ? `Share ${count} images` : "Share image"}
        </button>
      {/if}
      <button class="btn btn-secondary" onclick={requestClose} type="button">
        Close
      </button>
    </div>
  </dialog>
{/if}

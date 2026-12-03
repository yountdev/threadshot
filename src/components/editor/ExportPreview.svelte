<script lang="ts">
  import Export from "phosphor-svelte/lib/Export";

  import { editor } from "../../lib/editor.svelte";
  import { canShareFile } from "../../lib/exportFile";
  import AltText from "./AltText.svelte";

  const isVideo = $derived(editor.exported?.file.type.startsWith("video/") ?? false);
</script>

{#if editor.exported}
  <dialog
    {@attach (dialog) => dialog.showModal()}
    class="m-0 h-dvh max-h-none w-dvw max-w-none overscroll-contain bg-white p-4"
    aria-label={isVideo ? "Your video" : "Your image"}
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
          src={editor.exported.url}
          aria-label={editor.alt?.text || undefined}
        ></video>
      {:else}
        <img
          class="min-h-0 flex-1 object-contain"
          alt={editor.alt?.text || "Your thread"}
          src={editor.exported.url}
        />
        <p class="text-center text-sm text-ink-2">
          Press and hold the image to save it.
        </p>
      {/if}
      {#if editor.alt}
        <AltText text={editor.alt.text} />
      {/if}
      {#if canShareFile(editor.exported.file)}
        <button class="btn btn-primary" onclick={editor.shareExported} type="button">
          <Export size={20} weight="bold" aria-hidden="true" />
          {isVideo ? "Share video" : "Share image"}
        </button>
      {/if}
      <button class="btn btn-secondary" onclick={editor.closeExported} type="button">
        Close
      </button>
    </div>
  </dialog>
{/if}

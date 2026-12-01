<script lang="ts">
  import type { HistoryRemoval } from "../../lib/historyRemoval.svelte";

  let { removal }: { removal: HistoryRemoval } = $props();

  // The clock stops while the pointer or focus is on the toast.
  let isHovered = false;
  let isFocused = false;
  // A toast can go away under the pointer or with focus inside it.
  $effect.pre(() => {
    void removal.last;
    isHovered = false;
    isFocused = false;
  });
  const update = () => {
    if (isHovered || isFocused) {
      removal.hold();
    } else {
      removal.release();
    }
  };
</script>

<div class="pointer-events-none fixed inset-x-4 bottom-4 z-40 flex justify-center" role="status">
  {#if removal.last}
    <div
      class="panel pointer-events-auto flex w-full max-w-md items-center gap-4 py-2 pr-2 pl-4"
      aria-label="Deleted from history"
      role="group"
      onfocusin={() => ((isFocused = true), update())}
      onfocusout={() => ((isFocused = false), update())}
      onpointerenter={() => ((isHovered = true), update())}
      onpointerleave={() => ((isHovered = false), update())}
    >
      <p class="min-w-0 flex-1 truncate">
        Deleted <span class="font-semibold">{removal.last.title}</span>
      </p>
      <button class="btn btn-secondary btn-sm shrink-0" bind:this={removal.undoButton} onclick={removal.undo} type="button">
        Undo
      </button>
    </div>
  {/if}
</div>

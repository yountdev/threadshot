<script lang="ts">
  import type { HistoryRemoval } from "../../lib/historyRemoval.svelte";

  const TEXT_INPUTS = new Set(["", "text", "search", "url", "email", "tel", "password", "number"]);

  let { removal }: { removal: HistoryRemoval } = $props();

  const isEditable = (target: EventTarget | null) => {
    if (target instanceof HTMLTextAreaElement) {
      return true;
    }
    if (target instanceof HTMLInputElement) {
      return TEXT_INPUTS.has(target.type);
    }
    return target instanceof HTMLElement && target.isContentEditable;
  };

  $effect(() => {
    if (!removal.last) {
      return;
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || document.querySelector("dialog:modal")) {
        return;
      }
      if (event.key === "Escape") {
        event.preventDefault();
        removal.flush();
        return;
      }
      const isUndo =
        event.key.toLowerCase() === "z" &&
        (event.ctrlKey || event.metaKey) &&
        !event.shiftKey &&
        !event.altKey;
      if (isUndo && !isEditable(event.target)) {
        event.preventDefault();
        void removal.undo();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  });
</script>

<div class="pointer-events-none fixed inset-x-4 bottom-4 z-40 flex justify-center" role="status">
  {#if removal.last}
    <div
      bind:this={removal.toast}
      class="panel pointer-events-auto flex w-full max-w-md items-center gap-3 py-2 pr-2 pl-4"
      aria-label="Deleted from history"
      role="group"
    >
      <p class="min-w-0 flex-1 truncate">
        Deleted <span class="font-semibold">{removal.last.title}</span>
      </p>
      <div class="flex shrink-0 items-center gap-2">
        <button
          class="btn btn-secondary btn-sm shrink-0"
          bind:this={removal.undoButton}
          onclick={removal.undo}
          type="button"
        >
          Undo
        </button>
        <button
          class="btn btn-secondary btn-sm shrink-0"
          onclick={() => removal.flush()}
          type="button"
        >
          Dismiss
        </button>
      </div>
    </div>
  {/if}
</div>

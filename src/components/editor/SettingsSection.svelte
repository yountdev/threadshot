<script lang="ts">
  import CaretDown from "phosphor-svelte/lib/CaretDown";
  import type { Snippet } from "svelte";

  let {
    title,
    summary = "",
    children,
  }: { title: string; summary?: string; children: Snippet } = $props();

  let isOpen = $state(false);
  const id = $props.id();
</script>

<div>
  <h2 class="m-0">
    <button
      class="block-control block-header flex min-h-12 w-full items-center gap-3 px-4 text-left"
      aria-controls={id}
      aria-expanded={isOpen}
      onclick={() => (isOpen = !isOpen)}
      type="button"
    >
      <span class="text-sm font-semibold">{title}</span>
      <span class="ml-auto truncate text-sm font-normal text-ink-2">{summary}</span>
      <span class={["accordion-caret shrink-0", isOpen && "rotate-180"]}>
        <CaretDown size={16} weight="bold" aria-hidden="true" />
      </span>
    </button>
  </h2>
  <div {id} class="accordion-panel" data-open={isOpen || undefined} inert={!isOpen}>
    <div class="accordion-clip">
      <div class="px-4 pb-3">
        {@render children()}
      </div>
    </div>
  </div>
</div>

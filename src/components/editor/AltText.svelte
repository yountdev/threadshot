<script lang="ts">
  import Check from "phosphor-svelte/lib/Check";
  import Copy from "phosphor-svelte/lib/Copy";

  import { createAnnouncer } from "../../lib/announcer.svelte";
  import LiveRegion from "../ui/LiveRegion.svelte";

  let { text, class: className = "" }: { text: string; class?: string } = $props();

  const announcer = createAnnouncer();

  let copyState = $state<"idle" | "copied" | "failed">("idle");
  let isOpen = $state(false);
  let timer: ReturnType<typeof setTimeout> | undefined;

  const copy = async () => {
    clearTimeout(timer);
    try {
      await navigator.clipboard.writeText(text);
      copyState = "copied";
      announcer.announce("Copied");
    } catch {
      // The text is shown in full so it can be selected by hand.
      copyState = "failed";
      isOpen = true;
      announcer.announce("Couldn't copy. Select the text instead.");
    }
    timer = setTimeout(() => (copyState = "idle"), 2500);
  };

  $effect(() => () => clearTimeout(timer));
</script>

<div class={["box p-4", className]}>
  <div class="flex items-center justify-between gap-3">
    <h2 class="text-sm font-semibold">Alt text</h2>
    <button class="btn btn-secondary btn-sm" onclick={copy} type="button">
      {#if copyState === "copied"}
        <Check size={16} weight="bold" aria-hidden="true" />
        Copied
      {:else}
        <Copy size={16} weight="bold" aria-hidden="true" />
        Copy alt text
      {/if}
    </button>
  </div>
  <p class={["mt-2 text-sm break-words text-ink-2 select-text", !isOpen && "line-clamp-3"]}>{text}</p>
  <div class="flex items-center justify-between gap-3">
    <button class="btn-text" aria-expanded={isOpen} onclick={() => (isOpen = !isOpen)} type="button">
      {isOpen ? "Show less" : "Show all"}
    </button>
    <span class="text-sm text-ink-2">
      {copyState === "failed" ? "Couldn't copy. Select the text instead." : ""}
    </span>
  </div>
  <LiveRegion message={announcer.message} />
</div>

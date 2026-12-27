<script lang="ts">
  import Check from "phosphor-svelte/lib/Check";

  import { editor } from "../../../lib/editor.svelte";

  // Shown only while choosing, so it never reaches an export.
  let { id, isKept, label }: { id: string; isKept: boolean; label: string } = $props();
</script>

<button
  type="button"
  role="checkbox"
  aria-checked={isKept}
  aria-label={label}
  title={isKept ? "Drop" : "Keep"}
  class={[
    "relative inline-flex size-5 shrink-0 before:absolute before:-inset-2.5 before:content-[''] cursor-pointer items-center justify-center rounded-full border-2 transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ap-text",
    isKept ? "border-ap-text bg-ap-text text-ap-bg" : "border-ap-muted bg-transparent text-transparent",
  ]}
  onclick={() => editor.togglePick(id)}
>
  <Check size={12} weight="bold" aria-hidden="true" />
</button>

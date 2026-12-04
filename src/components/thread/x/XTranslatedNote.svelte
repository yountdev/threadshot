<script lang="ts">
  import { editor } from "../../../lib/editor.svelte";
  import { translatedNote } from "../../../lib/xTranslate";
  import type { XPost } from "../../../types/x";

  let { post, isLarge = false }: { post: XPost; isLarge?: boolean } = $props();

  const note = $derived(translatedNote(post, editor));
</script>

{#if note}
  <p class={["text-ap-muted", isLarge ? "mt-2 text-[15px]" : "mt-1 text-[13px]"]}>{note}</p>
{/if}

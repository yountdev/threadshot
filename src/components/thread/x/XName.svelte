<script lang="ts">
  import { editor } from "../../../lib/editor.svelte";
  import type { XAuthor } from "../../../types/x";
  import Redacted from "../Redacted.svelte";
  import Username from "../Username.svelte";
  import VerifiedBadge from "./VerifiedBadge.svelte";

  // `inline` puts the handle beside the name, as in a reply or quote.
  let { author, inline = false }: { author: XAuthor; inline?: boolean } =
    $props();

  const isHidden = $derived(
    editor.isCensorUsernames && editor.redactStyle === "hide"
  );
  const isScribble = $derived(
    editor.isCensorUsernames && editor.redactStyle === "scribble"
  );
</script>

{#if !isHidden}
  <span
    class={[
      "flex min-w-0 leading-5",
      inline ? "items-center gap-x-1" : "flex-col",
    ]}
  >
    {#if !inline || editor.xInlineNames !== "handle"}
      <span class={["flex min-w-0 items-center gap-1 font-bold", inline && "shrink"]}>
        {#if !editor.isCensorUsernames}
          <span class="truncate">{author.name}</span>
        {:else}
          <span class={["min-w-0 truncate", isScribble && "-my-[0.4em] py-[0.4em]"]}>
            <Redacted name={author.name} />
          </span>
        {/if}
        <VerifiedBadge kind={author.verified} size={inline ? 15 : 17} />
      </span>
    {/if}
    {#if !inline || editor.xInlineNames !== "name"}
      <span
        class={[
          "min-w-0 truncate text-ap-muted",
          inline && "shrink-[2]",
          isScribble && "-my-[0.4em] py-[0.4em]",
        ]}
      >
        <Username name={author.handle} prefix="@" />
      </span>
    {/if}
  </span>
{/if}

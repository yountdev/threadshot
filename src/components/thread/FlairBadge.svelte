<script lang="ts">
  import { flairTextColor } from "../../lib/flairContrast";
  import type { RedditFlair } from "../../types/reddit";
  import { proxiedImageSrc } from "./media/proxy";

  let { flair }: { flair: RedditFlair } = $props();

  let failedImage = $state<string | undefined>(undefined);
  // Reddit flair colors arrive as hex, "" or "transparent"; fall back to a
  // neutral label when there is no usable background.
  const hasBackground = $derived(
    Boolean(flair.backgroundColor) && flair.backgroundColor !== "transparent"
  );
  const textColor = $derived(flairTextColor(flair));
  const image = $derived(proxiedImageSrc(flair.img));
  const showImage = $derived(Boolean(image) && failedImage !== image);
</script>

{#if showImage || flair.text}
  <span
    class="inline-flex max-w-full items-center gap-1 rounded-md px-1.5 py-0.5 text-xs leading-4 font-semibold"
    style:background-color={hasBackground ? flair.backgroundColor : "var(--ap-line)"}
    style:color={textColor}
  >
    {#if showImage}
      <img
        class="size-3.5 shrink-0"
        alt=""
        onerror={() => (failedImage = image)}
        src={image}
      />
    {/if}
    {#if flair.text}<span class="truncate">{flair.text}</span>{/if}
  </span>
{/if}

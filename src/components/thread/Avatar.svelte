<script lang="ts">
  import { defaultAvatarColors } from "../../lib/defaultAvatar";
  import DefaultAvatar from "./DefaultAvatar.svelte";
  import { proxiedImageSrc } from "./media/proxy";

  let {
    src,
    name,
    size = 20,
    hasFallback = true,
    isSquare = false,
    variant = "reddit",
  }: {
    src?: string;
    name: string;
    size?: number;
    hasFallback?: boolean;
    isSquare?: boolean;
    variant?: "reddit" | "neutral";
  } = $props();

  let failedImage = $state<string | undefined>(undefined);
  // Reddit's pictures go through the proxy; the sample's own are served here.
  // A leading slash is not enough: "//host/..." is another site.
  const image = $derived(proxiedImageSrc(src));
  const hasFailed = $derived(Boolean(image) && failedImage === image);
</script>

{#if image && !hasFailed}
  <img
    class={[
      "shrink-0 bg-ap-line object-cover",
      isSquare ? "rounded-[22%]" : "rounded-full",
    ]}
    style:width="{size}px"
    style:height="{size}px"
    alt=""
    height={size}
    onerror={() => (failedImage = image)}
    src={image}
    width={size}
  />
{:else if hasFallback}
  <DefaultAvatar colors={defaultAvatarColors(name)} {size} {isSquare} {variant} />
{/if}

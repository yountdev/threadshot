<script lang="ts">
  import LogoMark from "../LogoMark.svelte";

  let { class: className = "" }: { class?: string } = $props();
</script>

<!-- The site's logo, muted while keeping AA contrast on light and dark cards. -->
<p
  data-split-keep
  class={[
    "flex items-center justify-end gap-1 font-display text-[13px] font-extrabold tracking-[-0.02em] whitespace-nowrap text-ap-muted",
    className,
  ]}
>
  <LogoMark class="size-[15px] shrink-0" isMono isSmall />
  <span>Threadshot.app</span>
</p>

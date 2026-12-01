<script lang="ts">
  let { class: className }: { class?: string } = $props();

  const isApple = /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);
</script>

<!-- Only where there is a keyboard and a pointer to drag with. -->
<p class={["hidden text-sm text-ink-2 pointer-fine:block", className]}>
  Or press <kbd class="kbd">{#if isApple}<span aria-hidden="true">⌘</span><span class="sr-only">Command</span>{:else}Ctrl{/if}</kbd>
  <kbd class="kbd">V</kbd> anywhere on the page, or drop a link onto it.
</p>

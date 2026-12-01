<script lang="ts">
  let { class: className }: { class?: string } = $props();
</script>

<!-- Always shown beside text that says what is loading, so it stays silent. -->
<span
  class={[
    "inline-block size-5 shrink-0 animate-spin rounded-full border-2 border-current border-t-transparent",
    className,
  ]}
  aria-hidden="true"
></span>

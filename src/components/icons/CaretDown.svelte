<script lang="ts">
  let { size = "1em", ...rest }: { size?: number | string; [key: string]: unknown } = $props();
  const isDecorative = $derived(rest["aria-label"] == null && rest["aria-labelledby"] == null);
</script>

<svg
  xmlns="http://www.w3.org/2000/svg"
  width={size}
  height={size}
  fill="currentColor"
  viewBox="0 0 256 256"
  aria-hidden={isDecorative ? "true" : undefined}
  {...rest}
>
  <path d="M216.49,104.49l-80,80a12,12,0,0,1-17,0l-80-80a12,12,0,0,1,17-17L128,159l71.51-71.52a12,12,0,0,1,17,17Z"/>
</svg>

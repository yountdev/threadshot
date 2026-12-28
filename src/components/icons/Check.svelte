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
  <path d="M232.49,80.49l-128,128a12,12,0,0,1-17,0l-56-56a12,12,0,1,1,17-17L96,183,215.51,63.51a12,12,0,0,1,17,17Z"/>
</svg>

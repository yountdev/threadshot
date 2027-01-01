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
  <path d="M228,128a12,12,0,0,1-12,12H140v76a12,12,0,0,1-24,0V140H40a12,12,0,0,1,0-24h76V40a12,12,0,0,1,24,0v76h76A12,12,0,0,1,228,128Z"/>
</svg>

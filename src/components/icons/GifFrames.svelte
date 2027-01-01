<script lang="ts">
  // Stacked frames, like a flipbook, for GIF exports. Drawn on Phosphor's 256
  // grid with its stroke widths so it sits with the other icons.
  let {
    size = 20,
    weight = "bold",
    ...rest
  }: { size?: number | string; weight?: "regular" | "bold"; [key: string]: unknown } = $props();
  const stroke = $derived(weight === "bold" ? 24 : 16);
  const isDecorative = $derived(rest["aria-label"] == null && rest["aria-labelledby"] == null);
</script>

<svg
  xmlns="http://www.w3.org/2000/svg"
  width={size}
  height={size}
  viewBox="0 0 256 256"
  fill="none"
  stroke="currentColor"
  stroke-linecap="round"
  stroke-linejoin="round"
  stroke-width={stroke}
  aria-hidden={isDecorative ? "true" : undefined}
  {...rest}
>
  <rect x="16" y="104" width="144" height="120" rx="12" />
  <path d="M52,68H184a12,12,0,0,1,12,12V188" />
  <path d="M88,32H220a12,12,0,0,1,12,12V152" />
</svg>

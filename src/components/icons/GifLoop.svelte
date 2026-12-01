<script lang="ts">
  // A looping picture for GIF exports, drawn on Phosphor's 256 grid with its
  // bold arrow so it sits with the other icons.
  let {
    size = 20,
    weight = "bold",
    ...rest
  }: { size?: number | string; weight?: "regular" | "bold"; [key: string]: unknown } = $props();
  const stroke = $derived(weight === "bold" ? 24 : 16);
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
  {...rest}
>
  <polyline points="184 104 232 104 232 56" />
  <path d="M188.4,192a88,88,0,1,1,1.83-126.23L232,104" />
  <path d="M80,152l30-40l22,26l14-16l30,30Z" fill="currentColor" stroke-width="12" />
</svg>

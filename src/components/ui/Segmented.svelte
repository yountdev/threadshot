<script lang="ts" generics="T extends string">
  interface Props {
    label: string;
    options: readonly { value: T; text: string }[];
    value: T;
    class?: string;
  }

  let {
    label,
    options,
    value = $bindable(),
    class: className = "",
  }: Props = $props();

  const uid = $props.id();
</script>

<div class={["option-row py-1", className]}>
  <span class="text-sm" id={uid}>{label}</span>
  <div
    class="option-control flex overflow-hidden rounded-ui border border-line"
    aria-labelledby={uid}
    role="radiogroup"
  >
    {#each options as option (option.value)}
      <button
        class={[
          "min-w-14 cursor-pointer px-2.5 text-sm font-medium transition-colors duration-150 -outline-offset-2",
          value === option.value
            ? "bg-ink text-white"
            : "bg-white text-ink hover:bg-canvas active:bg-line",
        ]}
        aria-checked={value === option.value}
        onclick={() => (value = option.value)}
        role="radio"
        type="button"
      >
        {option.text}
      </button>
    {/each}
  </div>
</div>

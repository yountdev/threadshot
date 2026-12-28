<script lang="ts" generics="T extends string">
  import { radioGroupKeys, radioTabIndex } from "../../lib/radioKeys";

  interface Props {
    label: string;
    options: readonly { value: T; text: string }[];
    value: T;
    class?: string;
    disabled?: boolean;
  }

  let {
    label,
    options,
    value = $bindable(),
    class: className = "",
    disabled = false,
  }: Props = $props();

  const uid = $props.id();
  const checkedIndex = $derived(options.findIndex((option) => option.value === value));
</script>

<div class={["option-row flex-wrap gap-y-1 py-1", className]}>
  <span class="text-sm" id={uid}>{label}</span>
  <div
    class="option-control ml-auto flex overflow-hidden rounded-ui border border-control-border"
    aria-labelledby={uid}
    {@attach radioGroupKeys}
    role="radiogroup"
  >
    {#each options as option, index (option.value)}
      <button
        class={[
          "min-w-14 cursor-pointer px-2.5 text-sm font-medium transition-colors duration-150 -outline-offset-2",
          value === option.value
            ? "bg-ink text-white"
            : "bg-white text-ink hover:bg-canvas active:bg-line",
          "disabled:cursor-not-allowed disabled:opacity-50",
        ]}
        aria-checked={value === option.value}
        {disabled}
        onclick={() => (value = option.value)}
        role="radio"
        tabindex={radioTabIndex(index, checkedIndex)}
        type="button"
      >
        {option.text}
      </button>
    {/each}
  </div>
</div>

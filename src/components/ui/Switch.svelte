<script lang="ts">
  interface Props {
    checked: boolean;
    label: string;
    // A longer explanation under the label, for settings pages.
    description?: string;
    disabled?: boolean;
  }

  let { checked = $bindable(), label, description, disabled = false }: Props = $props();
</script>

<label class={["group", disabled ? "cursor-not-allowed opacity-50" : "cursor-pointer", description ? "flex w-full items-start justify-between gap-4" : "option-row"]}>
  {#if description}
    <span class="flex flex-col gap-1">
      <span class="font-semibold">{label}</span>
      <span class="text-sm text-ink-2">{description}</span>
    </span>
  {:else}
    <span class="text-sm">{label}</span>
  {/if}
  <input class="peer sr-only" role="switch" type="checkbox" {disabled} bind:checked />
  <span
    class={[
      "relative h-6 w-10 shrink-0 rounded-full bg-control-border ring-1 ring-ink-2 ring-inset peer-checked:ring-transparent transition-colors duration-150 peer-checked:bg-accent peer-enabled:peer-checked:group-hover:bg-accent-hover peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-accent after:absolute after:top-0.5 after:left-0.5 after:size-5 after:rounded-full after:bg-white after:transition-transform after:duration-150 peer-checked:after:translate-x-4 motion-reduce:transition-none motion-reduce:after:transition-none",
      description && "mt-0.5",
    ]}
  ></span>
</label>

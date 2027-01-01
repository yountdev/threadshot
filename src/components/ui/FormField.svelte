<script lang="ts">
  import type { Snippet } from "svelte";

  export interface FormFieldControlProps {
    id: string;
    describedBy: string | undefined;
    invalid: boolean | undefined;
  }

  interface Props {
    label: string;
    id?: string;
    hint?: string;
    error?: string;
    // Links to an external form-level error element when multiple fields share one alert.
    externalErrorId?: string;
    isInvalid?: boolean;
    class?: string;
    labelClass?: string;
    hintClass?: string;
    errorClass?: string;
    children: Snippet<[FormFieldControlProps]>;
  }

  let {
    label,
    id,
    hint,
    error,
    externalErrorId,
    isInvalid = false,
    class: className = "flex flex-col gap-1",
    labelClass = "text-sm font-semibold",
    hintClass = "text-sm text-ink-2",
    errorClass = "text-sm font-medium text-accent",
    children,
  }: Props = $props();

  const uid = $props.id();
  const fieldId = $derived(id ?? uid);
  const hintId = $derived(hint ? `${fieldId}-hint` : undefined);
  const errorId = $derived(error ? `${fieldId}-error` : undefined);
  const describedBy = $derived(
    [hintId, errorId, externalErrorId].filter(Boolean).join(" ") || undefined
  );
  const invalid = $derived(Boolean(error) || isInvalid || undefined);
</script>

<div class={className}>
  <label class={labelClass} for={fieldId}>{label}</label>
  {@render children({ id: fieldId, describedBy, invalid })}
  {#if hint}
    <p id={hintId} class={hintClass}>{hint}</p>
  {/if}
  {#if error}
    <p id={errorId} class={errorClass} role="alert">{error}</p>
  {/if}
</div>

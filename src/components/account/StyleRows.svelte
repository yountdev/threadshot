<script lang="ts">
  import { account, errorMessage } from "../../lib/account.svelte";
  import { defaultStyleSummary } from "../../lib/defaultStyle";
  import { focusOnMount, restoreFocus } from "../../lib/focus";
  import { DEFAULTS_KEY } from "../../lib/savedOptions";
  import { savedStylePreset } from "../../lib/stylePresets";

  let { isBusy = $bindable(false) }: { isBusy?: boolean } = $props();

  let error = $state("");
  let isConfirmingReset = $state(false);
  let isEditing = $state(false);
  let resetButton = $state<HTMLButtonElement>();
  let editButton = $state<HTMLButtonElement>();
  let defaultStyleHeading = $state<HTMLSpanElement>();
  let savedStylesHeading = $state<HTMLSpanElement>();

  $effect(() => {
    if (account.isSignedIn) {
      account.loadStyles().catch((problem) => (error = errorMessage(problem)));
    }
  });

  const styles = $derived(account.styles ?? []);
  const summary = $derived(
    defaultStyleSummary(
      account.user?.settings ?? null,
      styles.map((style) => savedStylePreset(style.id, style.name, style.settings))
    )
  );

  const run = async (task: () => Promise<unknown>) => {
    isBusy = true;
    error = "";
    try {
      await task();
    } catch (problem) {
      error = errorMessage(problem);
    } finally {
      isBusy = false;
    }
  };

  // This browser keeps its own copy of the defaults, so it's cleared too.
  const reset = () =>
    run(async () => {
      await account.resetSettings();
      try {
        localStorage.removeItem(DEFAULTS_KEY);
      } catch {
        // Storage blocked: nothing was kept here.
      }
      isConfirmingReset = false;
      void restoreFocus([() => editButton, () => defaultStyleHeading]);
    });

  const cancelReset = () => {
    isConfirmingReset = false;
    void restoreFocus([() => resetButton, () => defaultStyleHeading]);
  };

  const remove = (id: string) =>
    run(async () => {
      const index = styles.findIndex((style) => style.id === id);
      const neighborId = (styles[index + 1] ?? styles[index - 1])?.id ?? null;
      await account.deleteStyle(id);
      if (!account.styles?.length) {
        isEditing = false;
      }
      void restoreFocus([
        () =>
          neighborId
            ? document.querySelector<HTMLElement>(`[data-style-delete="${CSS.escape(neighborId)}"]`)
            : null,
        () => editButton,
        () => savedStylesHeading,
      ]);
    });
</script>

<div class="setting-row flex-wrap items-center">
  <div class="flex min-w-0 flex-1 basis-56 flex-col gap-1">
    {#if isConfirmingReset}
      <span class="font-semibold">Reset your default style?</span>
      <span class="text-sm text-ink-2" id="reset-style-warning">
        New posts start with Classic again, on every device.
      </span>
    {:else}
      <span bind:this={defaultStyleHeading} tabindex="-1" class="font-semibold focus:outline-none">
        Default style: {summary.name}
      </span>
      <span class="text-sm text-ink-2">
        {summary.isCustom
          ? "New posts start with it on every device. Change it with Save as default in the editor."
          : "The built-in style. Use Save as default in the editor to start every post your way."}
      </span>
    {/if}
  </div>
  {#if isConfirmingReset}
    <div class="flex flex-wrap gap-2">
      <button
        class="btn btn-primary btn-sm"
        aria-describedby="reset-style-warning"
        disabled={isBusy}
        onclick={reset}
        type="button"
      >
        Yes, reset it
      </button>
      <button
        class="btn btn-secondary btn-sm"
        aria-describedby="reset-style-warning"
        onclick={cancelReset}
        type="button"
        use:focusOnMount
      >
        Keep it
      </button>
    </div>
  {:else if summary.isCustom}
    <button
      class="btn btn-secondary btn-sm"
      bind:this={resetButton}
      disabled={isBusy}
      onclick={() => (isConfirmingReset = true)}
      type="button"
    >
      Reset
    </button>
  {/if}
</div>

<div class="setting-row flex-wrap items-center">
  <div class="flex min-w-0 flex-1 basis-56 flex-col gap-1">
    <span bind:this={savedStylesHeading} tabindex="-1" class="font-semibold focus:outline-none">Saved styles</span>
    <span class="text-sm text-ink-2">
      {#if account.styles === null}
        Loading…
      {:else if styles.length}
        <span class="tabular-nums">{styles.length} of {account.stylesMax}</span>
        · {styles.map((style) => style.name).join(", ")}
      {:else}
        None yet. Use Save this style in the editor's style picker.
      {/if}
    </span>
  </div>
  {#if styles.length}
    <button
      class="btn btn-secondary btn-sm"
      aria-expanded={isEditing}
      bind:this={editButton}
      onclick={() => (isEditing = !isEditing)}
      type="button"
    >
      {isEditing ? "Done" : "Edit"}
    </button>
  {/if}
</div>

{#if isEditing}
  {#each styles as style (style.id)}
    <div class="setting-row items-center">
      <span class="min-w-0 break-words">{style.name}</span>
      <button
        class="btn btn-secondary btn-sm"
        aria-label="Delete {style.name}"
        data-style-delete={style.id}
        disabled={isBusy}
        onclick={() => remove(style.id)}
        type="button"
      >
        Delete
      </button>
    </div>
  {/each}
{/if}

{#if error}
  <p class="setting-row font-semibold text-accent" role="alert">{error}</p>
{/if}

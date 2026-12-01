<script lang="ts">
  import Plus from "phosphor-svelte/lib/Plus";
  import XIcon from "phosphor-svelte/lib/X";

  import { account, errorMessage } from "../../lib/account.svelte";
  import { editor } from "../../lib/editor.svelte";

  let { class: className = "" }: { class?: string } = $props();

  let isNaming = $state(false);
  let isEditing = $state(false);
  let isBusy = $state(false);
  let name = $state("");
  let error = $state<string | null>(null);
  let undo = $state<{ name: string; settings: Record<string, unknown> } | null>(null);
  let undoTimer: ReturnType<typeof setTimeout> | undefined;
  let nameInput = $state<HTMLInputElement>();

  $effect(() => {
    if (account.isSignedIn) {
      account.loadStyles().catch((problem) => (error = errorMessage(problem)));
    }
  });

  const styles = $derived(account.styles ?? []);
  const isFull = $derived(styles.length >= account.stylesMax);
  const taken = $derived(
    styles.find((style) => style.name.toLowerCase() === name.trim().toLowerCase()),
  );

  const startNaming = () => {
    error = null;
    isEditing = false;
    isNaming = true;
    name = "";
    queueMicrotask(() => nameInput?.focus());
  };

  const save = async (event: SubmitEvent) => {
    event.preventDefault();
    if (!name.trim() || isBusy) {
      return;
    }
    isBusy = true;
    error = null;
    try {
      await account.saveStyle(name, editor.defaultsSnapshot());
      isNaming = false;
    } catch (problem) {
      error = errorMessage(problem);
    } finally {
      isBusy = false;
    }
  };

  const remove = async (id: string) => {
    const style = styles.find((item) => item.id === id);
    error = null;
    try {
      await account.deleteStyle(id);
    } catch (problem) {
      error = errorMessage(problem);
      return;
    }
    if (style) {
      undo = { name: style.name, settings: style.settings };
      clearTimeout(undoTimer);
      undoTimer = setTimeout(() => (undo = null), 8000);
    }
    if (!account.styles?.length) {
      isEditing = false;
    }
  };

  const restore = async () => {
    if (!undo) {
      return;
    }
    const { name: undoName, settings } = undo;
    undo = null;
    try {
      await account.saveStyle(undoName, settings);
    } catch (problem) {
      error = errorMessage(problem);
    }
  };
</script>

{#if account.isSignedIn}
  <div class={["flex flex-col gap-2 py-3", className]}>
    <div class="flex items-center justify-between gap-3">
      <h2 class="text-sm font-semibold">Your styles</h2>
      {#if styles.length}
        <button
          class="btn-text min-h-9 pointer-coarse:min-h-11"
          aria-pressed={isEditing}
          onclick={() => {
            isEditing = !isEditing;
            isNaming = false;
          }}
          type="button"
        >
          {isEditing ? "Done" : "Edit"}
        </button>
      {/if}
    </div>

    <ul class="flex flex-wrap gap-2" aria-label="Your styles">
      {#each styles as style (style.id)}
        {@const isActive = editor.matchesSavedStyle(style.settings)}
        <li class="flex">
          {#if isEditing}
            <button
              class="style-chip gap-1.5 pr-2"
              aria-label={`Delete ${style.name}`}
              onclick={() => remove(style.id)}
              type="button"
            >
              {style.name}
              <XIcon size={14} weight="bold" aria-hidden="true" />
            </button>
          {:else}
            <button
              class="style-chip"
              aria-pressed={isActive}
              onclick={() => editor.applySavedStyle(style.settings)}
              title={`Use ${style.name}`}
              type="button"
            >
              {style.name}
            </button>
          {/if}
        </li>
      {/each}
      {#if !isNaming && !isEditing && !isFull}
        <li class="flex">
          <button class="style-chip gap-1.5 border-dashed pl-2.5" onclick={startNaming} type="button">
            <Plus size={14} weight="bold" aria-hidden="true" />
            {styles.length ? "Save current" : "Save these settings as a style"}
          </button>
        </li>
      {/if}
    </ul>

    {#if isNaming}
      <form class="flex gap-2" onsubmit={save}>
        <label class="sr-only" for="style-name">Style name</label>
        <input
          bind:this={nameInput}
          id="style-name"
          class="h-9 min-w-0 flex-1 rounded-ui border border-ink-2 bg-white px-2.5 text-sm pointer-coarse:h-11"
          autocomplete="off"
          maxlength={40}
          placeholder="Name, like Dark story"
          bind:value={name}
          onkeydown={(event) => event.key === "Escape" && (isNaming = false)}
        />
        <button class="btn btn-primary btn-sm" disabled={!name.trim() || isBusy} type="submit">
          {taken ? "Replace" : "Save"}
        </button>
        <button class="btn btn-secondary btn-sm" onclick={() => (isNaming = false)} type="button">
          Cancel
        </button>
      </form>
    {/if}

    <p class="text-sm text-ink-2" aria-live="polite">
      {#if error}
        <span class="font-semibold text-accent">{error}</span>
      {:else if undo}
        Deleted {undo.name}.
        <button class="btn-text min-h-0" onclick={restore} type="button">Undo</button>
      {:else if isFull && !isEditing}
        You have {account.stylesMax} styles. Delete one to save another.
      {/if}
    </p>
  </div>
{:else if account.isAvailable}
  <div class={["py-2", className]}>
    <button
      class="btn-text min-h-9 pointer-coarse:min-h-11"
      onclick={() => account.openSheet("Sign in to save your settings as named styles.")}
      type="button"
    >
      Sign in to save named styles
    </button>
  </div>
{/if}


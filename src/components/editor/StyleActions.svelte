<script lang="ts">
  import LinkSimple from "phosphor-svelte/lib/LinkSimple";
  import Plus from "phosphor-svelte/lib/Plus";
  import XIcon from "phosphor-svelte/lib/X";

  import { account, errorMessage } from "../../lib/account.svelte";
  import { editor } from "../../lib/editor.svelte";
  import { restoreFocus } from "../../lib/focus";
  import { stylePath } from "../../lib/styleCode";
  import { pickStyleSettings } from "../../lib/stylePresets";

  let isNaming = $state(false);
  let isEditing = $state(false);
  let isBusy = $state(false);
  let name = $state("");
  let error = $state<string | null>(null);
  let undo = $state<{ name: string; settings: Record<string, unknown> } | null>(null);
  let undoTimer: ReturnType<typeof setTimeout> | undefined;
  let nameInput = $state<HTMLInputElement>();
  let saveButton = $state<HTMLButtonElement>();
  let copyLinkButton = $state<HTMLButtonElement>();
  let editButton = $state<HTMLButtonElement>();
  let undoButton = $state<HTMLButtonElement>();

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

  const cancelNaming = () => {
    isNaming = false;
    void restoreFocus([() => saveButton, () => copyLinkButton]);
  };

  // A saved style holds what a built-in one does, so picking it never touches
  // comment counts or redaction.
  const save = async (event: SubmitEvent) => {
    event.preventDefault();
    if (!name.trim() || isBusy) {
      return;
    }
    isBusy = true;
    error = null;
    try {
      await account.saveStyle(name, editor.styleSettings);
      isNaming = false;
      void restoreFocus([() => saveButton, () => editButton, () => copyLinkButton]);
    } catch (problem) {
      error = errorMessage(problem);
    } finally {
      isBusy = false;
    }
  };

  const remove = async (id: string) => {
    const index = styles.findIndex((item) => item.id === id);
    const style = index >= 0 ? styles[index] : undefined;
    const neighborId = (styles[index + 1] ?? styles[index - 1])?.id ?? null;
    error = null;
    try {
      await account.deleteStyle(id);
    } catch (problem) {
      error = errorMessage(problem);
      return;
    }
    if (style) {
      undo = { name: style.name, settings: pickStyleSettings(style.settings) };
      clearTimeout(undoTimer);
      undoTimer = setTimeout(() => (undo = null), 8000);
    }
    if (!account.styles?.length) {
      isEditing = false;
    }
    void restoreFocus([
      () =>
        neighborId
          ? document.querySelector<HTMLElement>(`[data-style-chip="${CSS.escape(neighborId)}"]`)
          : null,
      () => undoButton,
      () => editButton,
      () => saveButton,
      () => copyLinkButton,
    ]);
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
    void restoreFocus([() => editButton, () => saveButton, () => copyLinkButton]);
  };

  // The link carries the settings in its path, so nothing is stored.
  let copyResult = $state<"copied" | "failed" | null>(null);
  let copyTimer: ReturnType<typeof setTimeout> | undefined;
  const copyStyleLink = async () => {
    const url = new URL(stylePath(editor.defaultsSnapshot()), location.origin).href;
    try {
      await navigator.clipboard.writeText(url);
      copyResult = "copied";
    } catch {
      copyResult = "failed";
    }
    clearTimeout(copyTimer);
    copyTimer = setTimeout(() => (copyResult = null), 2500);
  };
</script>

<div class="mt-3 flex flex-col gap-2 border-t border-line pt-3">
  <div class="grid grid-cols-2 gap-2">
    {#if account.isSignedIn}
      {#if !isFull}
        <button
          bind:this={saveButton}
          class="btn btn-secondary btn-sm gap-1.5 px-2"
          aria-expanded={isNaming}
          onclick={() => (isNaming ? cancelNaming() : startNaming())}
          type="button"
        >
          <Plus size={14} weight="bold" aria-hidden="true" />
          Save this style
        </button>
      {/if}
    {:else if account.isAvailable}
      <button
        class="btn btn-secondary btn-sm gap-1.5 px-2"
        onclick={() => account.openSheet("Sign in to save your own styles.")}
        type="button"
      >
        <Plus size={14} weight="bold" aria-hidden="true" />
        Save this style
      </button>
    {/if}
    <button bind:this={copyLinkButton} class="btn btn-secondary btn-sm gap-1.5 px-2" onclick={copyStyleLink} type="button">
      <LinkSimple size={14} weight="bold" aria-hidden="true" />
      <span aria-live="polite">
        {#if copyResult === "copied"}
          Link copied
        {:else if copyResult === "failed"}
          Could not copy
        {:else}
          Copy style link
        {/if}
      </span>
    </button>
    {#if account.isSignedIn && styles.length}
      <button
        bind:this={editButton}
        class="btn-text col-span-2 min-h-9 justify-self-end pointer-coarse:min-h-11"
        aria-pressed={isEditing}
        onclick={() => {
          isEditing = !isEditing;
          isNaming = false;
        }}
        type="button"
      >
        {isEditing ? "Done" : "Edit yours"}
      </button>
    {/if}
  </div>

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
        onkeydown={(event) => event.key === "Escape" && cancelNaming()}
      />
      <button class="btn btn-primary btn-sm" disabled={!name.trim() || isBusy} type="submit">
        {taken ? "Replace" : "Save"}
      </button>
      <button class="btn btn-secondary btn-sm" onclick={cancelNaming} type="button">
        Cancel
      </button>
    </form>
  {/if}

  {#if isEditing}
    <ul class="flex flex-wrap gap-2" aria-label="Delete your styles">
      {#each styles as style (style.id)}
        <li class="flex">
          <button
            class="style-chip gap-1.5 pr-2"
            aria-label={`Delete ${style.name}`}
            data-style-chip={style.id}
            onclick={() => remove(style.id)}
            type="button"
          >
            {style.name}
            <XIcon size={14} weight="bold" aria-hidden="true" />
          </button>
        </li>
      {/each}
    </ul>
  {/if}

  <p class={["text-sm text-ink-2", !(error || undo || (isFull && account.isSignedIn && !isEditing)) && "sr-only"]} aria-live="polite">
    {#if error}
      <span class="font-semibold text-accent">{error}</span>
    {:else if undo}
      Deleted {undo.name}.
      <button bind:this={undoButton} class="btn-text min-h-0" onclick={restore} type="button">Undo</button>
    {:else if isFull && account.isSignedIn && !isEditing}
      You have {account.stylesMax} styles. Delete one to save another.
    {/if}
  </p>
</div>

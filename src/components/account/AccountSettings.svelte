<script lang="ts">
  import { onMount, tick } from "svelte";

  import { account, errorMessage, type Passkey } from "../../lib/account.svelte";
  import { passkeyRemovalBlock, passkeyRemovalWarning } from "../../lib/passkeyRemoval";
  import FormField from "../ui/FormField.svelte";
  import Spinner from "../ui/Spinner.svelte";
  import Switch from "../ui/Switch.svelte";
  import PhotoUpload from "./PhotoUpload.svelte";
  import PublicLinks from "./PublicLinks.svelte";
  import RecoveryCodes from "./RecoveryCodes.svelte";
  import SectionNav from "./SectionNav.svelte";
  import ShortcutKey from "./ShortcutKey.svelte";
  import StyleRows from "./StyleRows.svelte";

  let error = $state("");
  let renameError = $state("");
  let isBusy = $state(false);
  let renaming = $state<string | null>(null);
  let newName = $state("");
  let removing = $state<string | null>(null);
  let newCodes = $state<string[] | null>(null);
  let isConfirmingDelete = $state(false);
  let historyEnabled = $state(true);
  let thumbnailsEnabled = $state(false);
  let deleteButton = $state<HTMLButtonElement>();

  const focusOnMount = (node: HTMLElement) => {
    node.focus();
  };

  // Puts focus back on the control that opened an inline form or confirmation.
  const refocus = async (find: () => HTMLElement | null | undefined) => {
    await tick();
    find()?.focus();
  };

  onMount(() => {
    account.load();
  });

  $effect(() => {
    if (account.user) {
      historyEnabled = account.user.historyEnabled;
      thumbnailsEnabled = account.user.thumbnailsEnabled;
    }
  });

  const SECTIONS = [
    { id: "editor", label: "Editor" },
    { id: "links", label: "Links" },
    { id: "photos", label: "Photos" },
    { id: "shortcut", label: "Shortcut" },
    { id: "security", label: "Sign-in" },
    { id: "account", label: "Account" },
  ];

  // Few codes left on a passkey-only account is one lost device from lockout.
  const codesNote = (left: number) =>
    left === 0
      ? "None left. Make new codes in case you lose your passkeys."
      : left <= 2
        ? `Only ${left} left. Make new codes in case you lose your passkeys.`
        : "Making new codes replaces all the old ones.";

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

  const day = (ms: number) =>
    new Date(ms).toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" });

  const startRename = (passkey: Passkey) => {
    removing = null;
    renameError = "";
    renaming = passkey.id;
    newName = passkey.name;
  };

  const saveRename = async (event: SubmitEvent, id: string) => {
    event.preventDefault();
    const trimmed = newName.trim();
    if (!trimmed) {
      renameError = "Enter a name for this passkey.";
      return;
    }
    renameError = "";
    isBusy = true;
    error = "";
    try {
      await account.renamePasskey(id, trimmed);
      renaming = null;
      refocus(() => document.querySelector<HTMLElement>(`[data-rename="${CSS.escape(id)}"]`));
    } catch (problem) {
      renameError = errorMessage(problem);
    } finally {
      isBusy = false;
    }
  };

  const cancelRename = (id: string) => {
    renaming = null;
    renameError = "";
    refocus(() => document.querySelector<HTMLElement>(`[data-rename="${CSS.escape(id)}"]`));
  };

  const startRemove = (id: string) => {
    renaming = null;
    removing = id;
  };

  const cancelRemove = (id: string) => {
    removing = null;
    refocus(() => document.querySelector<HTMLElement>(`[data-remove="${CSS.escape(id)}"]`));
  };

  // Focus goes to "Add a passkey" afterwards, since the removed row is gone.
  const confirmRemove = async (id: string) => {
    await run(() => account.removePasskey(id));
    if (!account.user?.passkeys.some((passkey) => passkey.id === id)) {
      removing = null;
      refocus(() => document.querySelector<HTMLElement>("[data-add-passkey]"));
    }
  };

  const cancelDelete = () => {
    isConfirmingDelete = false;
    refocus(() => deleteButton);
  };

  // Optimistic, reverted if the save fails so the switch matches what's stored.
  const toggleThumbnails = (value: boolean) => {
    const previous = thumbnailsEnabled;
    thumbnailsEnabled = value;
    return run(async () => {
      try {
        await account.setThumbnailsEnabled(value);
      } catch (problem) {
        thumbnailsEnabled = previous;
        throw problem;
      }
    });
  };

  const toggleHistory = (value: boolean) => {
    const previous = historyEnabled;
    historyEnabled = value;
    return run(async () => {
      try {
        await account.setHistoryEnabled(value);
      } catch (problem) {
        historyEnabled = previous;
        throw problem;
      }
    });
  };

  const deleteAccount = () =>
    run(async () => {
      await account.deleteAccount();
      location.assign("/");
    });

  const signOut = () =>
    run(async () => {
      await account.signOut();
      location.assign("/");
    });
</script>

<div class="account-page">
  <h1 class="heading text-4xl leading-[1.02] sm:text-5xl">Settings</h1>

  {#if account.isAvailable === null}
    <p class="flex items-center gap-3 text-ink-2" role="status"><Spinner />Loading…</p>
  {:else if !account.isAvailable}
    <p>Accounts are unavailable right now. Try again later.</p>
  {:else if !account.user}
    <div class="panel flex flex-col items-start gap-4 p-4 sm:p-5">
      <p>
        Sign in with a passkey to keep your default settings on every device and
        export GIFs and videos.
      </p>
      <button class="btn btn-primary" onclick={() => account.openSheet()} type="button">Sign in</button>
    </div>
  {:else}
    {@const user = account.user}
    {@const isLow = user.recoveryCodesLeft <= 2}
    {#if account.needsPasskey}
      <div class="panel flex flex-col items-start gap-4 border-accent p-4 sm:p-5" role="status">
        <p class="font-semibold">
          You signed in with a recovery code. Add a new passkey now so you can sign
          in next time.
        </p>
        <button class="btn btn-primary" disabled={isBusy} onclick={() => run(account.addPasskey)} type="button">
          Add a passkey
        </button>
      </div>
    {/if}

    <div class="grid max-w-none gap-y-8 lg:grid-cols-[12rem_minmax(0,48rem)] lg:gap-x-16">
      <SectionNav sections={SECTIONS} />

      <div class="flex min-w-0 flex-col gap-10">
        <section class="flex scroll-mt-16 flex-col gap-3 lg:scroll-mt-8" id="editor">
          <h2 class="heading text-2xl">Editor and history</h2>
          <div class="panel">
            <StyleRows bind:isBusy />
            <div class="setting-row">
              <Switch
                label="Keep my history"
                description="Each post's link, title, type, time and the settings used. The latest 500 are kept."
                bind:checked={() => historyEnabled, toggleHistory}
                disabled={isBusy}
              />
            </div>
            {#if user.thumbnailsAvailable && (historyEnabled || thumbnailsEnabled)}
              <div class="setting-row">
                <Switch
                  label="Keep a thumbnail of each image or video"
                  description="A small, low-quality copy of the top of each image, only visible to you. Turning this off deletes the ones kept."
                  bind:checked={() => thumbnailsEnabled, toggleThumbnails}
                  disabled={isBusy}
                />
              </div>
            {/if}
          </div>
        </section>

        <PublicLinks />

        <PhotoUpload />

        <ShortcutKey {day} />

        <section class="flex scroll-mt-16 flex-col gap-3 lg:scroll-mt-8" id="security">
          <h2 class="heading text-2xl">Sign-in and security</h2>
          <p class="text-ink-2">
            Passkeys are the only way into this account, so keep a backup passkey or
            recovery codes.
          </p>
          <div class="panel">
            {#each user.passkeys as passkey (passkey.id)}
              <div class="setting-row flex-wrap items-center">
                {#if renaming === passkey.id}
                  <form class="flex flex-1 flex-wrap items-end gap-2" onsubmit={(event) => saveRename(event, passkey.id)} novalidate>
                    <FormField
                      label="Passkey name"
                      error={renameError || undefined}
                      class="flex min-w-0 flex-1 basis-48 flex-col gap-1"
                    >
                      {#snippet children({ id, describedBy, invalid })}
                        <input
                          {id}
                          class="field w-full"
                          name="passkey-name"
                          aria-describedby={describedBy}
                          aria-invalid={invalid}
                          autocomplete="off"
                          maxlength="60"
                          required
                          spellcheck="false"
                          bind:value={newName}
                          use:focusOnMount
                        />
                      {/snippet}
                    </FormField>
                    <div class="flex gap-2">
                      <button class="btn btn-primary btn-sm h-11" disabled={isBusy} type="submit">Save</button>
                      <button class="btn btn-secondary btn-sm h-11" onclick={() => cancelRename(passkey.id)} type="button">
                        Cancel
                      </button>
                    </div>
                  </form>
                {:else if removing === passkey.id}
                  <div class="flex min-w-0 flex-1 basis-64 flex-col gap-1">
                    <span class="font-semibold break-words">Remove {passkey.name}?</span>
                    <span class="text-sm text-ink-2" id="remove-warning-{passkey.id}">
                      {passkeyRemovalWarning(user.recoveryCodesLeft)}
                    </span>
                  </div>
                  <div class="flex flex-wrap gap-2">
                    <button
                      class="btn btn-primary btn-sm"
                      aria-describedby="remove-warning-{passkey.id}"
                      disabled={isBusy}
                      onclick={() => confirmRemove(passkey.id)}
                      type="button"
                    >
                      Yes, remove it
                    </button>
                    <button
                      class="btn btn-secondary btn-sm"
                      aria-describedby="remove-warning-{passkey.id}"
                      onclick={() => cancelRemove(passkey.id)}
                      type="button"
                      use:focusOnMount
                    >
                      Keep it
                    </button>
                  </div>
                {:else}
                  <div class="flex min-w-0 flex-1 basis-56 flex-col gap-1">
                    <span class="font-semibold break-words">{passkey.name}</span>
                    <span class="text-sm text-ink-2">
                      Added {day(passkey.createdAt)}{passkey.lastUsedAt
                        ? ` · last used ${day(passkey.lastUsedAt)}`
                        : ""}{passkey.synced ? " · synced" : ""}
                    </span>
                  </div>
                  <div class="flex gap-2">
                    <button
                      class="btn btn-secondary btn-sm"
                      aria-label="Rename {passkey.name}"
                      data-rename={passkey.id}
                      onclick={() => startRename(passkey)}
                      type="button"
                    >
                      Rename
                    </button>
                    {#if !passkeyRemovalBlock(user.passkeys.length)}
                      <button
                        class="btn btn-secondary btn-sm"
                        aria-label="Remove {passkey.name}"
                        data-remove={passkey.id}
                        disabled={isBusy}
                        onclick={() => startRemove(passkey.id)}
                        type="button"
                      >
                        Remove
                      </button>
                    {/if}
                  </div>
                {/if}
              </div>
            {:else}
              <p class="setting-row text-ink-2">No passkeys on this account yet.</p>
            {/each}
            <div class="setting-row flex-wrap items-center">
              {#if user.passkeys.length === 1}
                <span class="text-sm text-ink-2">
                  This is your only passkey, so it can't be removed. Add another one first.
                </span>
              {/if}
              <button
                class="btn btn-secondary btn-sm"
                data-add-passkey
                disabled={isBusy}
                onclick={() => run(account.addPasskey)}
                type="button"
              >
                Add a passkey
              </button>
            </div>
            <div class="setting-row flex-wrap items-center">
              <div class="flex flex-col gap-1">
                <span class="font-semibold tabular-nums">Recovery codes: {user.recoveryCodesLeft} of 10 left</span>
                <span class={["text-sm", isLow ? "font-semibold text-accent" : "text-ink-2"]}>
                  {codesNote(user.recoveryCodesLeft)}
                </span>
              </div>
              {#if !newCodes}
                <button
                  class={["btn btn-sm", isLow ? "btn-primary" : "btn-secondary"]}
                  disabled={isBusy}
                  onclick={() => run(async () => (newCodes = await account.newRecoveryCodes()))}
                  type="button"
                >
                  Make new codes
                </button>
              {/if}
            </div>
            {#if newCodes}
              <div class="setting-row flex-col items-stretch">
                <p class="font-semibold" tabindex="-1" use:focusOnMount>Save these now. They won't be shown again.</p>
                <RecoveryCodes codes={newCodes} />
              </div>
            {/if}
          </div>
        </section>

        <section class="flex scroll-mt-16 flex-col gap-3 lg:scroll-mt-8" id="account">
          <h2 class="heading text-2xl">Account</h2>
          <div class="panel">
            <div class="setting-row flex-wrap items-center">
              <div class="flex flex-col gap-1">
                <span class="font-semibold">Download a copy</span>
                <span class="text-sm text-ink-2">
                  Everything your account holds, including your history, as a JSON file.
                </span>
              </div>
              <button class="btn btn-secondary btn-sm" disabled={isBusy} onclick={() => run(account.downloadData)} type="button">
                Download my data
              </button>
            </div>
            <div class="setting-row flex-wrap items-center">
              <div class="flex flex-col gap-1">
                <span class="font-semibold">Sign out</span>
                <span class="text-sm text-ink-2">On this device only. Your passkeys keep working.</span>
              </div>
              <button class="btn btn-secondary btn-sm" disabled={isBusy} onclick={signOut} type="button">Sign out</button>
            </div>
            <div class="setting-row flex-wrap items-center">
              <div class="flex flex-col gap-1">
                <span class="font-semibold">Delete account</span>
                <span class="text-sm text-ink-2" id="delete-warning">
                  {isConfirmingDelete
                    ? "This removes your passkeys, saved settings, recovery codes and history right away. Remove the passkey from your device or password manager afterwards too."
                    : "Removes everything right away. This can't be undone."}
                </span>
              </div>
              <div class="flex flex-wrap gap-2">
                {#if isConfirmingDelete}
                  <button class="btn btn-primary btn-sm" aria-describedby="delete-warning" disabled={isBusy} onclick={deleteAccount} type="button">
                    Yes, delete everything
                  </button>
                  <button
                    class="btn btn-secondary btn-sm"
                    aria-describedby="delete-warning"
                    onclick={cancelDelete}
                    type="button"
                    use:focusOnMount
                  >
                    Keep my account
                  </button>
                {:else}
                  <button class="btn btn-secondary btn-sm" bind:this={deleteButton} onclick={() => (isConfirmingDelete = true)} type="button">
                    Delete account
                  </button>
                {/if}
              </div>
            </div>
          </div>
          {#if user.isAdmin}
            <p class="text-sm text-ink-2">
              Admin:
              <a class="link" href="/admin/stats">Stats</a> ·
              <a class="link" href="/admin/shares">Shares</a>
            </p>
          {/if}
        </section>
      </div>
    </div>
  {/if}

  {#if error}
    <p class="panel sticky bottom-4 border-accent p-4 font-semibold" role="alert">{error}</p>
  {/if}
</div>

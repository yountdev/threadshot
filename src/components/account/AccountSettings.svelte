<script lang="ts">
  import { onMount } from "svelte";

  import { account, errorMessage, type Passkey } from "../../lib/account.svelte";
  import Switch from "../ui/Switch.svelte";
  import RecoveryCodes from "./RecoveryCodes.svelte";
  import SignInSheet from "./SignInSheet.svelte";

  let error = $state("");
  let isBusy = $state(false);
  let renaming = $state<string | null>(null);
  let newName = $state("");
  let newCodes = $state<string[] | null>(null);
  let isConfirmingDelete = $state(false);
  let historyEnabled = $state(true);
  let thumbnailsEnabled = $state(false);

  onMount(() => {
    account.load();
  });

  $effect(() => {
    if (account.user) {
      historyEnabled = account.user.historyEnabled;
      thumbnailsEnabled = account.user.thumbnailsEnabled;
    }
  });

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
    renaming = passkey.id;
    newName = passkey.name;
  };

  const saveRename = (event: SubmitEvent, id: string) => {
    event.preventDefault();
    return run(async () => {
      await account.renamePasskey(id, newName);
      renaming = null;
    });
  };

  const toggleThumbnails = (value: boolean) =>
    run(() => account.setThumbnailsEnabled(value)).then(() => {
      thumbnailsEnabled = account.user?.thumbnailsEnabled ?? thumbnailsEnabled;
    });

  const toggleHistory = (value: boolean) =>
    run(() => account.setHistoryEnabled(value)).then(() => {
      if (account.user) {
        historyEnabled = account.user.historyEnabled;
      }
    });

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

<div class="mx-auto flex max-w-2xl flex-col gap-10 px-4 py-10">
  <h1 class="heading text-4xl">Your account</h1>

  {#if account.isAvailable === null}
    <p class="text-ink-2">Loading…</p>
  {:else if !account.isAvailable}
    <p>Accounts are unavailable right now. Try again later.</p>
  {:else if !account.user}
    <div class="flex flex-col items-start gap-3">
      <p>You're not signed in.</p>
      <button class="btn btn-primary" onclick={account.openSheet} type="button">Sign in</button>
    </div>
  {:else}
    {@const user = account.user}
    {#if account.needsPasskey}
      <div class="flex flex-col items-start gap-3 border-2 border-accent p-4" role="status">
        <p class="font-semibold">
          You signed in with a recovery code. Add a new passkey now so you can sign
          in next time.
        </p>
        <button class="btn btn-primary" disabled={isBusy} onclick={() => run(account.addPasskey)} type="button">
          Add a passkey
        </button>
      </div>
    {/if}

    <section class="flex flex-col gap-3">
      <h2 class="heading text-2xl">Passkeys</h2>
      <p class="text-sm text-ink-2">
        Any of these signs you in. Add a second one, such as a security key or
        another device, as a backup.
      </p>
      <ul class="flex flex-col divide-y divide-line border border-line">
        {#each user.passkeys as passkey (passkey.id)}
          <li class="flex flex-wrap items-center justify-between gap-3 p-4">
            {#if renaming === passkey.id}
              <form class="flex flex-1 gap-2" onsubmit={(event) => saveRename(event, passkey.id)}>
                <input class="field flex-1" aria-label="Passkey name" maxlength="60" required bind:value={newName} />
                <button class="btn btn-primary h-9 text-sm" disabled={isBusy} type="submit">Save</button>
                <button class="btn btn-secondary h-9 text-sm" onclick={() => (renaming = null)} type="button">
                  Cancel
                </button>
              </form>
            {:else}
              <div class="flex flex-col">
                <span class="font-semibold">{passkey.name}</span>
                <span class="text-sm text-ink-2">
                  Added {day(passkey.createdAt)}{passkey.lastUsedAt
                    ? ` · last used ${day(passkey.lastUsedAt)}`
                    : ""}{passkey.synced ? " · synced" : ""}
                </span>
              </div>
              <div class="flex gap-2">
                <button class="btn btn-secondary h-9 text-sm" onclick={() => startRename(passkey)} type="button">
                  Rename
                </button>
                {#if user.passkeys.length > 1}
                  <button
                    class="btn btn-secondary h-9 text-sm"
                    disabled={isBusy}
                    onclick={() => run(() => account.removePasskey(passkey.id))}
                    type="button"
                  >
                    Remove
                  </button>
                {/if}
              </div>
            {/if}
          </li>
        {/each}
      </ul>
      <button class="btn btn-secondary self-start" disabled={isBusy} onclick={() => run(account.addPasskey)} type="button">
        Add a passkey
      </button>
    </section>

    <section class="flex flex-col gap-3">
      <h2 class="heading text-2xl">Recovery codes</h2>
      <p class="text-sm text-ink-2">
        {user.recoveryCodesLeft} of 10 left. Making new codes replaces all the old ones.
      </p>
      {#if newCodes}
        <p class="text-sm font-semibold">Save these now. They won't be shown again.</p>
        <RecoveryCodes codes={newCodes} />
      {:else}
        <button
          class="btn btn-secondary self-start"
          disabled={isBusy}
          onclick={() => run(async () => (newCodes = await account.newRecoveryCodes()))}
          type="button"
        >
          Make new codes
        </button>
      {/if}
    </section>

    <section class="flex flex-col gap-3">
      <h2 class="heading text-2xl">Export history</h2>
      <Switch label="Keep a history of my exports" bind:checked={() => historyEnabled, toggleHistory} />
      <p class="text-sm text-ink-2">
        Each post's link, title, type, time and the settings used. The latest 500
        are kept.
      </p>
      {#if account.user?.thumbnailsAvailable && historyEnabled}
        <Switch label="Keep a small thumbnail of each export" bind:checked={() => thumbnailsEnabled, toggleThumbnails} />
        <p class="text-sm text-ink-2">
          Off unless you turn it on. A small, low-quality copy of the top of the
          image, only visible to you. Turning this off deletes the ones kept.
        </p>
      {/if}
      <a class="link self-start text-sm" href="/history">See your export history</a>
    </section>

    <section class="flex flex-col items-start gap-3">
      <h2 class="heading text-2xl">Your data</h2>
      <p class="text-sm text-ink-2">
        Everything your account holds, including your export history, as a JSON file.
      </p>
      <button class="btn btn-secondary" disabled={isBusy} onclick={() => run(account.downloadData)} type="button">
        Download my data
      </button>
    </section>

    <section class="flex flex-col items-start gap-3">
      <h2 class="heading text-2xl">Sign out or delete</h2>
      <div class="flex flex-wrap gap-2">
        <button class="btn btn-secondary" disabled={isBusy} onclick={signOut} type="button">Sign out</button>
        {#if isConfirmingDelete}
          <button class="btn btn-primary" disabled={isBusy} onclick={deleteAccount} type="button">
            Yes, delete everything
          </button>
          <button class="btn btn-secondary" onclick={() => (isConfirmingDelete = false)} type="button">
            Keep my account
          </button>
        {:else}
          <button class="btn btn-secondary" onclick={() => (isConfirmingDelete = true)} type="button">
            Delete account
          </button>
        {/if}
      </div>
      {#if isConfirmingDelete}
        <p class="text-sm text-ink-2">
          This removes your passkeys, saved settings, recovery codes and export history right away.
          Remove the passkey from your device or password manager afterwards too.
        </p>
      {/if}
    </section>
  {/if}

  {#if error}
    <p class="text-sm font-semibold text-accent" role="alert">{error}</p>
  {/if}
</div>

{#if account.isSheetOpen}
  <SignInSheet />
{/if}

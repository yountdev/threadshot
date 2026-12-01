<script lang="ts">
  import { onMount, tick } from "svelte";

  import { account, errorMessage, type HistoryEntry } from "../../lib/account.svelte";
  import { HistoryRemoval } from "../../lib/historyRemoval.svelte";
  import Spinner from "../ui/Spinner.svelte";
  import HistoryItem from "./HistoryItem.svelte";
  import UndoToast from "./UndoToast.svelte";

  let entries = $state<HistoryEntry[]>([]);
  let next = $state<string | null>(null);
  let isLoaded = $state(false);
  let loadFailed = $state(false);
  let isBusy = $state(false);
  let isConfirmingClear = $state(false);
  let error = $state("");
  let historyEnabled = $state(true);
  let isLoadingOlder = $state(false);
  let clearButton = $state<HTMLButtonElement>();

  const focusOnMount = (node: HTMLElement) => {
    node.focus();
  };

  const cancelClear = async () => {
    isConfirmingClear = false;
    await tick();
    clearButton?.focus();
  };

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

  const loadPage = async (before: string | null) => {
    loadFailed = false;
    isLoadingOlder = before !== null;
    await run(async () => {
      const page = await account.listExports(before);
      entries = before ? [...entries, ...page.exports] : page.exports;
      next = page.next;
      isLoaded = true;
    });
    loadFailed = !isLoaded;
    isLoadingOlder = false;
  };

  onMount(() => {
    const stop = account.onChange((user) => {
      if (user) {
        historyEnabled = user.historyEnabled;
        if (!isLoaded) {
          loadPage(null);
        }
      }
    });
    account.load();
    const stopListening = removal.listen();
    return () => {
      stop();
      stopListening();
    };
  });

  const removal = new HistoryRemoval({
    get: () => entries,
    set: (next) => (entries = next),
    onError: (message) => (error = message),
  });

  const clearAll = () =>
    run(async () => {
      await account.clearExports();
      removal.forget();
      entries = [];
      next = null;
      isConfirmingClear = false;
    });

  const dayLabel = (ms: number) => {
    const date = new Date(ms);
    const today = new Date();
    const yesterday = new Date(today.getFullYear(), today.getMonth(), today.getDate() - 1);
    if (date.toDateString() === today.toDateString()) return "Today";
    if (date.toDateString() === yesterday.toDateString()) return "Yesterday";
    return date.toLocaleDateString(undefined, {
      weekday: "long",
      month: "long",
      day: "numeric",
      year: date.getFullYear() === today.getFullYear() ? undefined : "numeric",
    });
  };

  const groups = $derived.by(() => {
    const out: { label: string; entries: HistoryEntry[] }[] = [];
    for (const entry of entries) {
      const label = dayLabel(entry.createdAt);
      if (out.at(-1)?.label === label) {
        out.at(-1)?.entries.push(entry);
      } else {
        out.push({ label, entries: [entry] });
      }
    }
    return out;
  });
</script>

<div class="account-page">
  <h1 class="heading text-4xl leading-[1.02] sm:text-5xl">History</h1>

  {#if account.isAvailable === null}
    <p class="flex items-center gap-3 text-ink-2" role="status"><Spinner />Loading…</p>
  {:else if !account.isAvailable}
    <p>Accounts are unavailable right now. Try again later.</p>
  {:else if !account.user}
    <div class="panel flex flex-col items-start gap-4 p-4 sm:p-5">
      <p>Sign in to see the posts you've exported and open them again with the same settings.</p>
      <button class="btn btn-primary" onclick={() => account.openSheet()} type="button">Sign in</button>
    </div>
  {:else}
    {#if !historyEnabled}
      <p class="panel p-4 sm:p-5" role="status">
        History is off, so new exports aren't kept.
        <a class="link" href="/account">Turn it on in settings</a>.
      </p>
    {/if}

    {#if loadFailed}
      <div class="panel flex flex-col items-start gap-4 p-4 sm:p-5" role="alert">
        <p>{error}</p>
        <button class="btn btn-secondary btn-sm" disabled={isBusy} onclick={() => loadPage(null)} type="button">
          Try again
        </button>
      </div>
    {:else if !isLoaded}
      <p class="flex items-center gap-3 text-ink-2" role="status"><Spinner />Loading…</p>
    {:else if entries.length === 0}
      {#if historyEnabled}
        <div class="panel flex flex-col items-start gap-4 p-4 sm:p-5">
          <p>Nothing yet. Posts you export while signed in show up here, newest first.</p>
          <a class="btn btn-primary" href="/">Make an image</a>
        </div>
      {/if}
    {:else}
      {#each groups as group (group.label)}
        <section class="flex flex-col gap-3">
          <h2 class="heading text-xl">{group.label}</h2>
          <ul class="panel">
            {#each group.entries as entry (entry.id)}
              <HistoryItem {entry} {isBusy} onremove={removal.remove} />
            {/each}
          </ul>
        </section>
      {/each}

      {#if next}
        <button class="btn btn-secondary self-start" disabled={isBusy} onclick={() => loadPage(next)} type="button">
          {#if isLoadingOlder}
            <Spinner />
            Loading…
          {:else}
            Show older
          {/if}
        </button>
      {/if}

      <div class="flex flex-col items-start gap-1 border-t border-line pt-6 text-sm text-ink-2">
        {#if isConfirmingClear}
          <p class="font-semibold text-ink" id="clear-warning">This removes every entry right away.</p>
          <div class="mt-2 flex flex-wrap gap-2">
            <button class="btn btn-primary btn-sm" aria-describedby="clear-warning" disabled={isBusy} onclick={clearAll} type="button">
              Yes, clear all
            </button>
            <button class="btn btn-secondary btn-sm" aria-describedby="clear-warning" onclick={cancelClear} type="button" use:focusOnMount>
              Keep it
            </button>
          </div>
        {:else}
          <button class="btn-text" bind:this={clearButton} onclick={() => (isConfirmingClear = true)} type="button">
            Clear all history
          </button>
        {/if}
      </div>
    {/if}
  {/if}

  <UndoToast {removal} />

  {#if error && !loadFailed}
    <p class="panel sticky bottom-4 border-accent p-4 font-semibold" role="alert">{error}</p>
  {/if}
</div>

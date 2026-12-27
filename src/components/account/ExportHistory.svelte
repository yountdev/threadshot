<script lang="ts">
  import { onMount } from "svelte";

  import { account, errorMessage, type HistoryEntry, type HistoryTag } from "../../lib/account.svelte";
  import { focusOnMount, restoreFocus } from "../../lib/focus";
  import { appendEntries, hasTag, orderEntries, retally } from "../../lib/historyList";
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
  let searchInput = $state<HTMLInputElement>();
  let allTagButton = $state<HTMLButtonElement>();
  let historyHeading = $state<HTMLHeadingElement>();
  let tags = $state<HistoryTag[]>([]);
  // The tag the list is filtered by, kept in the address as ?tag=.
  let activeTag = $state<string | null>(new URLSearchParams(location.search).get("tag"));
  let search = $state("");
  let shownSearch = $state("");
  let hasAny = $state(false);
  let searchTimer: ReturnType<typeof setTimeout> | undefined;
  let pageRequest = 0;

  const cancelClear = () => {
    isConfirmingClear = false;
    void restoreFocus([() => clearButton, () => historyHeading]);
  };

  let pendingRuns = 0;

  const run = async (task: () => Promise<unknown>, isCurrent = () => true) => {
    pendingRuns += 1;
    isBusy = true;
    error = "";
    try {
      await task();
    } catch (problem) {
      if (isCurrent()) {
        error = errorMessage(problem);
      }
    } finally {
      pendingRuns -= 1;
      if (pendingRuns === 0) {
        isBusy = false;
      }
    }
  };

  const loadPage = async (before: string | null) => {
    const request = ++pageRequest;
    const isCurrent = () => request === pageRequest;
    if (before === null) {
      removal.flush();
    }
    const query = search.trim();
    const tag = activeTag;
    loadFailed = false;
    isLoadingOlder = before !== null;
    await run(async () => {
      const page = await account.listExports(before, { tag, search: query });
      if (!isCurrent()) {
        return;
      }
      entries = before ? appendEntries(entries, page.exports) : orderEntries([...(page.pinned ?? []), ...page.exports]);
      tags = page.tags ?? tags;
      next = page.next;
      shownSearch = query;
      if (!query && !tag) {
        hasAny = entries.length > 0;
      }
      isLoaded = true;
    }, isCurrent);
    if (!isCurrent()) {
      return;
    }
    loadFailed = !isLoaded;
    isLoadingOlder = false;
  };

  const onSearchInput = () => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => {
      if (search.trim() !== shownSearch) {
        loadPage(null);
      }
    }, 250);
  };

  const submitSearch = (event: SubmitEvent) => {
    event.preventDefault();
    clearTimeout(searchTimer);
    loadPage(null);
  };

  const escapeSearch = (event: KeyboardEvent) => {
    if (event.key === "Escape" && search) {
      event.preventDefault();
      clearSearch();
    }
  };

  const clearSearch = () => {
    search = "";
    clearTimeout(searchTimer);
    if (shownSearch) {
      loadPage(null);
    }
    void restoreFocus([() => searchInput, () => historyHeading]);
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
      clearTimeout(searchTimer);
      stop();
      stopListening();
    };
  });

  const removal = new HistoryRemoval({
    get: () => entries,
    set: (next) => (entries = next),
    onError: (message) => (error = message),
    onChange: (before, after) => (tags = retally(tags, before, after)),
  });

  // Resolves true once the change is saved, so the tag field can clear.
  const update = async (id: string, change: { pinned?: boolean; tags?: string[] }) => {
    let saved = false;
    await run(async () => {
      const before = entries.find((entry) => entry.id === id);
      const entry = await account.updateExport(id, change);
      tags = retally(tags, before?.tags ?? [], entry.tags);
      entries = orderEntries(
        entries
          .map((item) => (item.id === id ? entry : item))
          .filter((item) => !activeTag || item.id !== id || hasTag(item, activeTag) || change.tags === undefined)
      );
      saved = true;
    });
    return saved;
  };

  const filterBy = (tag: string | null) => {
    activeTag = tag;
    const url = new URL(location.href);
    if (tag) {
      url.searchParams.set("tag", tag);
    } else {
      url.searchParams.delete("tag");
    }
    history.replaceState(history.state, "", url);
    loadPage(null);
  };

  const showEverything = () => {
    filterBy(null);
    void restoreFocus([() => allTagButton, () => searchInput, () => historyHeading]);
  };

  const knownTags = $derived(tags.map((tag) => tag.name));
  const pinned = $derived(entries.filter((entry) => entry.pinnedAt !== null));

  const clearAll = () =>
    run(async () => {
      await account.clearExports();
      removal.forget();
      entries = [];
      tags = [];
      next = null;
      hasAny = false;
      search = "";
      shownSearch = "";
      isConfirmingClear = false;
      void restoreFocus([() => historyHeading]);
    });

  const dayLabel = (ms: number) => {
    const date = new Date(ms);
    const today = new Date();
    const yesterday = new Date(today.getFullYear(), today.getMonth(), today.getDate() - 1);
    if (date.toDateString() === today.toDateString()) {
      return "Today";
    }
    if (date.toDateString() === yesterday.toDateString()) {
      return "Yesterday";
    }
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
      if (entry.pinnedAt !== null) {
        continue;
      }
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
  <h1 bind:this={historyHeading} tabindex="-1" class="heading text-4xl leading-[1.02] focus:outline-none sm:text-5xl">
    History
  </h1>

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
        <a class="link" href="/account#editor">Turn it on in settings</a>.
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
    {:else}
      {#if hasAny || shownSearch || activeTag}
        <form class="flex flex-col gap-2" role="search" onsubmit={submitSearch}>
          <label class="font-semibold" for="history-search">Search history</label>
          <div class="flex gap-2">
            <input
              bind:this={searchInput}
              class="field min-w-0 flex-1 [&::-webkit-search-cancel-button]:appearance-none"
              id="history-search"
              type="search"
              autocomplete="off"
              enterkeyhint="search"
              placeholder="Words, @handle or r/subreddit"
              bind:value={search}
              oninput={onSearchInput}
              onkeydown={escapeSearch}
            />
            {#if search}
              <button class="btn btn-secondary" onclick={clearSearch} type="button">Clear</button>
            {/if}
          </div>
        </form>
      {/if}
      <p class="sr-only" role="status">
        {shownSearch && entries.length > 0 ? `${entries.length}${next ? " or more" : ""} found` : ""}
      </p>

      {#if tags.length > 0}
        <div class="flex flex-wrap items-center gap-2" role="group" aria-label="Show entries tagged">
          <button
            bind:this={allTagButton}
            class="tag-chip cursor-pointer"
            aria-pressed={activeTag === null}
            onclick={() => filterBy(null)}
            type="button"
          >
            All
          </button>
          {#each tags as tag (tag.name)}
            <button
              class="tag-chip cursor-pointer"
              aria-pressed={activeTag?.toLowerCase() === tag.name.toLowerCase()}
              onclick={() => filterBy(tag.name)}
              type="button"
            >
              <span class="truncate">{tag.name}</span>
              <span class="font-normal tabular-nums opacity-75">{tag.count}</span>
            </button>
          {/each}
        </div>
      {/if}

      <UndoToast {removal} />

      {#if entries.length === 0 && shownSearch && !activeTag}
        <p class="panel p-4 sm:p-5" role="status">Nothing in your history matches “{shownSearch}”.</p>
      {:else if entries.length === 0 && activeTag}
        <div class="panel flex flex-col items-start gap-4 p-4 sm:p-5" role="status">
          <p>
            {#if shownSearch}
              Nothing tagged “{activeTag}” matches “{shownSearch}”.
            {:else}
              Nothing tagged “{activeTag}” yet.
            {/if}
          </p>
          <button class="btn btn-secondary btn-sm" onclick={showEverything} type="button">Show everything</button>
        </div>
      {:else if entries.length === 0}
        {#if historyEnabled}
          <div class="panel flex flex-col items-start gap-4 p-4 sm:p-5">
            <p>Nothing yet. Posts you export while signed in show up here, newest first.</p>
            <a class="btn btn-primary" href="/">Make an image</a>
          </div>
        {/if}
      {:else}
        {#if pinned.length > 0}
          <section class="flex flex-col gap-3">
            <h2 class="heading text-xl">Pinned</h2>
            <ul class="panel">
              {#each pinned as entry (entry.id)}
                <HistoryItem {entry} {isBusy} {knownTags} onremove={removal.remove} onupdate={update} ontag={filterBy} showDay />
              {/each}
            </ul>
          </section>
        {/if}

        {#each groups as group (group.label)}
          <section class="flex flex-col gap-3">
            <h2 class="heading text-xl">{group.label}</h2>
            <ul class="panel">
              {#each group.entries as entry (entry.id)}
                <HistoryItem {entry} {isBusy} {knownTags} onremove={removal.remove} onupdate={update} ontag={filterBy} />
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

        {#if !activeTag && !shownSearch}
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
    {/if}
  {/if}

  {#if error && !loadFailed}
    <p class="panel sticky bottom-4 border-accent p-4 font-semibold" role="alert">{error}</p>
  {/if}
</div>

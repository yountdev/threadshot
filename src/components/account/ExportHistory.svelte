<script lang="ts">
  import Trash from "phosphor-svelte/lib/Trash";
  import { onMount } from "svelte";

  import { account, errorMessage, type HistoryEntry } from "../../lib/account.svelte";
  import { editorTargetFor } from "../../lib/links";
  import { storeReopenSettings } from "../../lib/savedOptions";
  import AccountHeader from "./AccountHeader.svelte";

  let entries = $state<HistoryEntry[]>([]);
  let next = $state<string | null>(null);
  let isLoaded = $state(false);
  let isBusy = $state(false);
  let isConfirmingClear = $state(false);
  let error = $state("");
  let historyEnabled = $state(true);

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

  const loadPage = (before: string | null) =>
    run(async () => {
      const page = await account.listExports(before);
      entries = before ? [...entries, ...page.exports] : page.exports;
      next = page.next;
      isLoaded = true;
    });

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
    return () => {
      stop();
    };
  });

  const remove = (id: string) =>
    run(async () => {
      await account.deleteExport(id);
      entries = entries.filter((entry) => entry.id !== id);
    });

  const clearAll = () =>
    run(async () => {
      await account.clearExports();
      entries = [];
      next = null;
      isConfirmingClear = false;
    });

  const open = (entry: HistoryEntry) => {
    const target = editorTargetFor(new URL(entry.sourceUrl));
    if (!target) {
      return;
    }
    if (entry.settings) {
      storeReopenSettings(entry.settings);
    }
    location.assign(target.path);
  };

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

  const time = (ms: number) =>
    new Date(ms).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });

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
  <AccountHeader page="history" />

  {#if account.isAvailable === null}
    <p class="text-ink-2">Loading…</p>
  {:else if !account.isAvailable}
    <p>Accounts are unavailable right now. Try again later.</p>
  {:else if !account.user}
    <div class="panel flex flex-col items-start gap-4 p-5">
      <p>Sign in to see the posts you've exported and open them again with the same settings.</p>
      <button class="btn btn-primary" onclick={() => account.openSheet()} type="button">Sign in</button>
    </div>
  {:else}
    {#if !historyEnabled}
      <p class="panel p-4" role="status">
        History is off, so new exports aren't kept.
        <a class="link" href="/account">Turn it on in settings</a>
      </p>
    {/if}

    {#if !isLoaded}
      <p class="text-ink-2">Loading…</p>
    {:else if entries.length === 0}
      {#if historyEnabled}
        <div class="panel flex flex-col items-start gap-4 p-5">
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
              <li class="setting-row flex-wrap items-center">
                {#if entry.hasThumbnail}
                  <img
                    class="h-20 w-14 shrink-0 border border-line bg-canvas object-cover object-top"
                    alt=""
                    loading="lazy"
                    src="/api/me/exports/{encodeURIComponent(entry.id)}/thumbnail"
                  />
                {/if}
                <div class="flex min-w-0 flex-1 basis-56 flex-col gap-1">
                  <span class="line-clamp-2 font-semibold break-words">{entry.title}</span>
                  <span class="text-sm text-ink-2 tabular-nums">
                    {entry.kind.toUpperCase()} · {time(entry.createdAt)} ·
                    <a class="link" href={entry.sourceUrl} rel="noopener noreferrer" target="_blank">
                      View on {entry.platform === "x" ? "X" : "Reddit"}
                    </a>
                  </span>
                </div>
                <div class="-mr-2 flex shrink-0 items-center gap-1">
                  <button class="btn btn-secondary btn-sm" onclick={() => open(entry)} type="button">
                    Open
                  </button>
                  <button
                    class="btn-icon disabled:cursor-not-allowed disabled:opacity-50"
                    aria-label="Delete {entry.title}"
                    disabled={isBusy}
                    onclick={() => remove(entry.id)}
                    title="Delete"
                    type="button"
                  >
                    <Trash size={20} aria-hidden="true" />
                  </button>
                </div>
              </li>
            {/each}
          </ul>
        </section>
      {/each}

      {#if next}
        <button class="btn btn-secondary self-start" disabled={isBusy} onclick={() => loadPage(next)} type="button">
          Show older
        </button>
      {/if}

      <div class="flex flex-col items-start gap-1 border-t border-line pt-6 text-sm text-ink-2">
        {#if entries.some((entry) => entry.platform === "reddit")}
          <p>
            Reddit posts open with your Reddit key. No key? Send the post from Reddit
            again and it opens with your usual settings.
          </p>
        {/if}
        {#if isConfirmingClear}
          <p class="mt-2 font-semibold text-ink">This removes every entry right away.</p>
          <div class="mt-2 flex flex-wrap gap-2">
            <button class="btn btn-primary btn-sm" disabled={isBusy} onclick={clearAll} type="button">
              Yes, clear all
            </button>
            <button class="btn btn-secondary btn-sm" onclick={() => (isConfirmingClear = false)} type="button">
              Keep it
            </button>
          </div>
        {:else}
          <button class="btn-text" onclick={() => (isConfirmingClear = true)} type="button">
            Clear all history
          </button>
        {/if}
      </div>
    {/if}
  {/if}

  {#if error}
    <p class="panel sticky bottom-4 border-accent p-4 font-semibold" role="alert">{error}</p>
  {/if}
</div>

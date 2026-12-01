<script lang="ts">
  import { onMount } from "svelte";

  import { account, errorMessage, type HistoryEntry } from "../../lib/account.svelte";
  import { editorTargetFor } from "../../lib/links";
  import { storeReopenSettings } from "../../lib/savedOptions";
  import Switch from "../ui/Switch.svelte";
  import SignInSheet from "./SignInSheet.svelte";

  let entries = $state<HistoryEntry[]>([]);
  let next = $state<string | null>(null);
  let isLoaded = $state(false);
  let isBusy = $state(false);
  let isConfirmingClear = $state(false);
  let error = $state("");
  let historyEnabled = $state(true);
  let thumbnailsEnabled = $state(false);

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
        thumbnailsEnabled = user.thumbnailsEnabled;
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

  const toggleHistory = (value: boolean) =>
    run(() => account.setHistoryEnabled(value)).then(() => {
      historyEnabled = account.user?.historyEnabled ?? historyEnabled;
    });

  // Turning thumbnails off deletes them, so the list drops them too.
  const toggleThumbnails = (value: boolean) =>
    run(() => account.setThumbnailsEnabled(value)).then(() => {
      thumbnailsEnabled = account.user?.thumbnailsEnabled ?? thumbnailsEnabled;
      if (!thumbnailsEnabled) {
        entries = entries.map((entry) => ({ ...entry, hasThumbnail: false }));
      }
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

<div class="mx-auto flex max-w-2xl flex-col gap-8 px-4 py-10">
  <div class="flex flex-wrap items-baseline justify-between gap-3">
    <h1 class="heading text-4xl">Export history</h1>
    {#if account.user}
      <a class="link text-sm" href="/account">Account settings</a>
    {/if}
  </div>

  {#if account.isAvailable === null}
    <p class="text-ink-2">Loading…</p>
  {:else if !account.isAvailable}
    <p>Accounts are unavailable right now. Try again later.</p>
  {:else if !account.user}
    <div class="flex flex-col items-start gap-3">
      <p>Sign in to see the posts you've exported.</p>
      <button class="btn btn-primary" onclick={account.openSheet} type="button">Sign in</button>
    </div>
  {:else}
    <section class="flex flex-col gap-2">
      <Switch label="Keep a history of my exports" bind:checked={() => historyEnabled, toggleHistory} />
      <p class="text-sm text-ink-2">
        Each post's link, title, type, time and the settings used. Turning this
        off stops new entries and keeps the ones below.
      </p>
      {#if account.user.thumbnailsAvailable && historyEnabled}
        <Switch label="Keep a small thumbnail of each export" bind:checked={() => thumbnailsEnabled, toggleThumbnails} />
        <p class="text-sm text-ink-2">
          Off unless you turn it on. A small, low-quality copy of the top of the
          image, only visible to you. Turning this off deletes the ones kept.
        </p>
      {/if}
    </section>

    {#if !isLoaded}
      <p class="text-ink-2">Loading…</p>
    {:else if entries.length === 0}
      <p class="text-ink-2">
        {historyEnabled
          ? "Nothing yet. Posts you export while signed in show up here."
          : "History is off, so new exports aren't kept."}
      </p>
    {:else}
      {#if entries.some((entry) => entry.platform === "reddit")}
        <p class="text-sm text-ink-2">
          Reddit posts open with your Reddit key. No key? Send the post from Reddit
          again and it opens with your usual settings.
        </p>
      {/if}
      {#each groups as group (group.label)}
        <section class="flex flex-col gap-2">
          <h2 class="text-sm font-semibold text-ink-2">{group.label}</h2>
          <ul class="flex flex-col divide-y divide-line border border-line">
            {#each group.entries as entry (entry.id)}
              <li class="flex flex-col gap-3 p-4 sm:flex-row sm:items-center sm:justify-between">
                {#if entry.hasThumbnail}
                  <img
                    class="h-24 w-16 shrink-0 border border-line bg-canvas object-cover object-top"
                    alt=""
                    loading="lazy"
                    src="/api/me/exports/{encodeURIComponent(entry.id)}/thumbnail"
                  />
                {/if}
                <div class="flex min-w-0 flex-1 flex-col gap-1">
                  <span class="line-clamp-2 font-semibold break-words">{entry.title}</span>
                  <span class="text-sm text-ink-2">
                    {entry.platform === "x" ? "X" : "Reddit"} · {entry.kind.toUpperCase()} · {time(entry.createdAt)}
                    · <a class="link" href={entry.sourceUrl} rel="noopener noreferrer" target="_blank">
                      View on {entry.platform === "x" ? "X" : "Reddit"}
                    </a>
                  </span>
                </div>
                <div class="flex shrink-0 gap-2">
                  <button class="btn btn-primary h-9 text-sm" onclick={() => open(entry)} type="button">
                    Open
                  </button>
                  <button
                    class="btn btn-secondary h-9 text-sm"
                    disabled={isBusy}
                    onclick={() => remove(entry.id)}
                    type="button"
                  >
                    Delete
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

      <section class="flex flex-col items-start gap-2">
        {#if isConfirmingClear}
          <p class="text-sm text-ink-2">This removes every entry right away.</p>
          <div class="flex flex-wrap gap-2">
            <button class="btn btn-primary" disabled={isBusy} onclick={clearAll} type="button">
              Yes, clear all
            </button>
            <button class="btn btn-secondary" onclick={() => (isConfirmingClear = false)} type="button">
              Keep it
            </button>
          </div>
        {:else}
          <button class="btn btn-secondary" onclick={() => (isConfirmingClear = true)} type="button">
            Clear all
          </button>
        {/if}
      </section>
    {/if}
  {/if}

  {#if error}
    <p class="text-sm font-semibold text-accent" role="alert">{error}</p>
  {/if}
</div>

{#if account.isSheetOpen}
  <SignInSheet />
{/if}

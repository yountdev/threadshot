<script lang="ts">
  import Trash from "phosphor-svelte/lib/Trash";

  import type { HistoryEntry } from "../../lib/account.svelte";
  import { credentials } from "../../lib/credentials.svelte";
  import { editorTargetFor, mastodonTargetFor } from "../../lib/links";
  import { storeReopenSettings } from "../../lib/savedOptions";

  interface Props {
    entry: HistoryEntry;
    isBusy: boolean;
    // Shows the day as well as the time, for lists not grouped by day.
    showDay?: boolean;
    onremove: (id: string) => void;
  }

  let { entry, isBusy, showDay = false, onremove }: Props = $props();

  const SITE_NAMES = { x: "X", reddit: "Reddit", hn: "Hacker News", bsky: "Bluesky", mastodon: "Mastodon" };
  const site = $derived(SITE_NAMES[entry.platform] ?? "Reddit");

  const when = $derived.by(() => {
    const date = new Date(entry.createdAt);
    const time = date.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
    if (!showDay || date.toDateString() === new Date().toDateString()) {
      return time;
    }
    return `${date.toLocaleDateString(undefined, { month: "short", day: "numeric" })}, ${time}`;
  });

  let isKeyHintShown = $state(false);

  // Reopening applies the settings used for this export once. Without a Reddit
  // key the editor can't load the post, so explain instead of navigating.
  const open = () => {
    if (entry.platform === "reddit" && credentials.value === null) {
      isKeyHintShown = true;
      return;
    }
    // The visitor already chose to load a Mastodon post off the known list.
    const url = new URL(entry.sourceUrl);
    const target =
      editorTargetFor(url) ?? (entry.platform === "mastodon" ? mastodonTargetFor(url) : null);
    if (!target) {
      return;
    }
    if (entry.settings) {
      storeReopenSettings(entry.settings);
    }
    location.assign(target.path);
  };
</script>

<li class="setting-row items-center" data-history-id={entry.id}>
  {#if entry.hasThumbnail}
    <img
      class="h-20 w-14 shrink-0 border border-line bg-canvas object-cover object-top"
      width="56"
      height="80"
      alt=""
      loading="lazy"
      src="/api/me/exports/{encodeURIComponent(entry.id)}/thumbnail"
    />
  {/if}
  <div class="flex min-w-0 flex-1 flex-col gap-1">
    <button
      class="line-clamp-2 cursor-pointer text-left font-semibold break-words underline-offset-2 hover:underline"
      onclick={open}
      type="button"
    >
      {entry.title}
    </button>
    <span class="text-sm text-ink-2 tabular-nums">
      {entry.kind.toUpperCase()} · {when} ·
      <a class="link" href={entry.sourceUrl} rel="noopener noreferrer" target="_blank"
        >View on {site}<span class="sr-only"> (opens in a new tab)</span></a
      >
    </span>
    {#if isKeyHintShown}
      <p class="text-sm text-ink-2" role="status">
        Reddit posts open with a Reddit key. Send this post from Reddit again to reopen it.
        <a class="link" href="/get-a-key">Get a key</a>
      </p>
    {/if}
  </div>
  <div class="-mr-2 flex shrink-0 items-center gap-1">
    <!-- On phones the title opens the entry, which leaves room for it. -->
    <button class="btn btn-secondary btn-sm max-sm:hidden" aria-hidden="true" tabindex="-1" onclick={open} type="button">Open</button>
    <button
      class="btn-icon"
      aria-label="Delete {entry.title}"
      data-history-delete
      disabled={isBusy}
      onclick={() => onremove(entry.id)}
      title="Delete"
      type="button"
    >
      <Trash size={20} aria-hidden="true" />
    </button>
  </div>
</li>

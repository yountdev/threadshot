<script lang="ts">
  import { expiresIn } from "../../lib/expiry";
  import ArrowSquareOut from "../icons/ArrowSquareOutRegular.svelte";
  import Copy from "../icons/CopyRegular.svelte";
  import LinkSimple from "../icons/LinkSimple.svelte";
  import PushPinFill from "../icons/PushPinFill.svelte";
  import PushPinRegular from "../icons/PushPinRegular.svelte";
  import Tag from "../icons/Tag.svelte";
  import TagFill from "../icons/TagFill.svelte";
  import Trash from "../icons/Trash.svelte";
  import Close from "../icons/Close.svelte";
  import { tick } from "svelte";

  import { account, errorMessage, type HistoryEntry } from "../../lib/account.svelte";
  import { credentials } from "../../lib/credentials.svelte";
  import { dismissPopover, restoreFocus } from "../../lib/focus";
  import { editorTargetFor, mastodonTargetFor } from "../../lib/links";
  import { PLATFORM_NAMES } from "../../lib/platforms";
  import { storeReopenSettings } from "../../lib/savedOptions";

  interface Props {
    entry: HistoryEntry;
    isBusy: boolean;
    // Shows the day as well as the time, for lists not grouped by day.
    showDay?: boolean;
    onremove: (id: string) => void;
    onupdate: (id: string, change: { pinned?: boolean; tags?: string[] }) => Promise<boolean>;
    // Tag names the account already uses, offered while typing.
    knownTags?: string[];
    // Filters the list by a tag; without it, tags link to /history.
    ontag?: (name: string) => void;
  }

  let { entry, isBusy, showDay = false, onremove, onupdate, knownTags = [], ontag }: Props = $props();

  const MAX_TAGS = 5;
  const MAX_TAG_LENGTH = 24;

  let isEditingTags = $state(false);
  let draft = $state("");
  let tagInput = $state<HTMLInputElement>();
  let tagButton = $state<HTMLButtonElement>();

  const suggestions = $derived(
    knownTags.filter((name) => !entry.tags.some((tag) => tag.toLowerCase() === name.toLowerCase()))
  );

  const editTags = async () => {
    isEditingTags = true;
    await tick();
    tagInput?.focus();
  };

  const closeTags = async () => {
    isEditingTags = false;
    draft = "";
    await tick();
    tagButton?.focus();
  };

  const addTag = async (event: SubmitEvent) => {
    event.preventDefault();
    const name = draft.replace(/\s+/g, " ").trim().replace(/^#+/, "");
    if (!name) {
      return;
    }
    if (entry.tags.some((tag) => tag.toLowerCase() === name.toLowerCase())) {
      draft = "";
      return;
    }
    if (await onupdate(entry.id, { tags: [...entry.tags, name] })) {
      draft = "";
      tagInput?.focus();
    }
  };

  const removeTag = async (name: string) => {
    const index = entry.tags.indexOf(name);
    const neighbor = entry.tags[index + 1] ?? entry.tags[index - 1] ?? null;
    if (await onupdate(entry.id, { tags: entry.tags.filter((tag) => tag !== name) })) {
      void restoreFocus([
        () =>
          neighbor
            ? document.querySelector<HTMLElement>(
                `[data-history-id="${CSS.escape(entry.id)}"] [data-remove-tag="${CSS.escape(neighbor)}"]`
              )
            : null,
        () => tagInput,
        () => tagButton,
      ]);
    }
  };

  const site = $derived(PLATFORM_NAMES[entry.platform] ?? "Reddit");

  const when = $derived.by(() => {
    const date = new Date(entry.createdAt);
    const time = date.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
    if (!showDay || date.toDateString() === new Date().toDateString()) {
      return time;
    }
    return `${date.toLocaleDateString(undefined, { month: "short", day: "numeric" })}, ${time}`;
  });

  let isKeyHintShown = $state(false);

  let isShareDeleted = $state(false);
  let isConfirmingShare = $state(false);
  let isShareBusy = $state(false);
  let isCopied = $state(false);
  let shareError = $state("");
  let isShareMenuOpen = $state(false);
  let shareButton = $state<HTMLButtonElement>();
  let keepShareButton = $state<HTMLButtonElement>();
  let deleteShareMenuButton = $state<HTMLButtonElement>();
  let copyTimer: ReturnType<typeof setTimeout> | undefined;

  const share = $derived(
    entry.share && !isShareDeleted && entry.share.expiresAt > Date.now() ? entry.share : null
  );
  const shareUrl = $derived(share ? `${location.origin}/s/${share.id}` : "");
  const expiry = $derived(
    share
      ? share.held
        ? "Under review"
        : expiresIn(share.expiresAt)
      : ""
  );

  const copyShare = async () => {
    shareError = "";
    try {
      await navigator.clipboard.writeText(shareUrl);
      isCopied = true;
      clearTimeout(copyTimer);
      copyTimer = setTimeout(() => (isCopied = false), 2000);
    } catch {
      shareError = "Couldn't copy the link. Select it and copy it by hand.";
    }
  };

  const closeShareMenu = (refocus = true) => {
    isShareMenuOpen = false;
    isConfirmingShare = false;
    shareError = "";
    if (refocus) {
      void restoreFocus([() => shareButton]);
    }
  };

  const startConfirmShare = () => {
    isConfirmingShare = true;
    void restoreFocus([() => keepShareButton]);
  };

  const cancelConfirmShare = () => {
    isConfirmingShare = false;
    void restoreFocus([() => deleteShareMenuButton, () => shareButton]);
  };

  const shareMenuDismiss = dismissPopover((refocus) => closeShareMenu(refocus));

  const deleteShare = async () => {
    if (!share) {
      return;
    }
    isShareBusy = true;
    shareError = "";
    try {
      await account.deleteShare(share.id);
      isShareDeleted = true;
      isConfirmingShare = false;
      isShareMenuOpen = false;
      await tick();
      tagButton?.focus();
    } catch (problem) {
      shareError = errorMessage(problem);
    } finally {
      isShareBusy = false;
    }
  };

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

<!-- Phones stack the actions under the title so it gets the full width. -->
<li
  class="setting-row grid items-start gap-x-3 gap-y-1 sm:items-center sm:gap-x-4 {entry.hasThumbnail
    ? 'grid-cols-[auto_minmax(0,1fr)] sm:grid-cols-[auto_minmax(0,1fr)_auto]'
    : 'grid-cols-[minmax(0,1fr)] sm:grid-cols-[minmax(0,1fr)_auto]'}"
  data-history-id={entry.id}
>
  {#if entry.hasThumbnail}
    <img
      class="row-span-2 h-16 w-12 border border-line bg-canvas object-cover object-top sm:row-span-1 sm:h-20 sm:w-14"
      width="56"
      height="80"
      alt=""
      loading="lazy"
      src="/api/me/exports/{encodeURIComponent(entry.id)}/thumbnail"
    />
  {/if}
  <div class="flex min-w-0 flex-col gap-1">
    <!-- Safari ignores line-clamp on a button itself, so it sits on the span. -->
    <button
      class="block w-full cursor-pointer text-left font-semibold underline-offset-2 hover:underline"
      onclick={open}
      type="button"
    >
      <span class="line-clamp-2 break-words">{entry.title}</span>
    </button>
    <span class="text-sm text-ink-2 tabular-nums">
      {entry.kinds.join(", ").toUpperCase()} · {when} ·
      <a class="link whitespace-nowrap" href={entry.sourceUrl} rel="noopener noreferrer" target="_blank"
        >View on {site}<span class="sr-only"> (opens in a new tab)</span></a
      >
    </span>
    {#if entry.tags.length > 0 || isEditingTags || share}
      <!-- On phones the link menu lines up with the row, so it never runs off screen. -->
      <div class="relative flex flex-wrap items-center gap-1.5">
        {#if entry.tags.length > 0 || isEditingTags}
        <ul class="contents" aria-label="Tags">
          {#each entry.tags as tag (tag)}
            <li class="tag-chip">
              {#if isEditingTags}
                <span class="truncate">{tag}</span>
                <button
                  class="-mr-1.5 flex size-7 cursor-pointer items-center justify-center rounded-ui hover:bg-line pointer-coarse:size-9"
                  aria-label="Remove tag {tag}"
                  data-remove-tag={tag}
                  disabled={isBusy}
                  onclick={() => removeTag(tag)}
                  type="button"
                >
                  <Close size={14} aria-hidden="true" />
                </button>
              {:else if ontag}
                <button class="truncate cursor-pointer" onclick={() => ontag(tag)} type="button">{tag}</button>
              {:else}
                <a class="truncate" href="/history?{new URLSearchParams({ tag })}">{tag}</a>
              {/if}
            </li>
          {/each}
        </ul>
        {/if}
        {#if share}
          <div class="sm:relative" {@attach (node) => (isShareMenuOpen ? shareMenuDismiss(node) : undefined)}>
            <button
              bind:this={shareButton}
              class="tag-chip cursor-pointer bg-white"
              aria-controls="share-menu-{entry.id}"
              aria-expanded={isShareMenuOpen}
              aria-label="Public link, {expiry.toLowerCase()}"
              onclick={() => (isShareMenuOpen ? closeShareMenu() : (isShareMenuOpen = true))}
              title="Public link"
              type="button"
            >
              <LinkSimple class="shrink-0" size={16} aria-hidden="true" />
              <span class="truncate">{expiry}</span>
            </button>
            {#if isShareMenuOpen}
              <div
                id="share-menu-{entry.id}"
                class="absolute top-full left-0 z-20 mt-1 flex w-64 max-sm:max-w-full flex-col border-2 border-ink bg-white text-sm"
              >
                <a class="link truncate px-3 py-2.5" href={shareUrl} rel="noopener" target="_blank"
                  >{location.host}/s/{share.id}<span class="sr-only"> (opens in a new tab)</span></a
                >
                {#if isConfirmingShare}
                  <div class="flex flex-col gap-2 border-t border-line p-3">
                    <span id="share-warning-{entry.id}">Anyone with the link will lose access.</span>
                    <div class="flex gap-2">
                      <button
                        class="btn btn-primary btn-sm"
                        aria-describedby="share-warning-{entry.id}"
                        disabled={isShareBusy}
                        onclick={deleteShare}
                        type="button"
                      >
                        Delete link
                      </button>
                      <button
                        bind:this={keepShareButton}
                        class="btn btn-secondary btn-sm"
                        onclick={cancelConfirmShare}
                        type="button"
                      >
                        Keep
                      </button>
                    </div>
                  </div>
                {:else}
                  <div class="flex flex-col border-t border-line py-1">
                    <button class="menu-item" onclick={copyShare} type="button">
                      <Copy class="shrink-0" size={18} aria-hidden="true" />
                      {isCopied ? "Copied" : "Copy link"}
                    </button>
                    <a class="menu-item" href={shareUrl} rel="noopener" target="_blank">
                      <ArrowSquareOut class="shrink-0" size={18} aria-hidden="true" />
                      Open link<span class="sr-only"> (opens in a new tab)</span>
                    </a>
                    <button
                      bind:this={deleteShareMenuButton}
                      class="menu-item"
                      onclick={startConfirmShare}
                      type="button"
                    >
                      <Trash class="shrink-0" size={18} aria-hidden="true" />
                      Delete link
                    </button>
                  </div>
                {/if}
                <span class="sr-only" role="status">{isCopied ? "Link copied" : ""}</span>
                {#if shareError}
                  <p class="border-t border-line p-3 text-accent" role="alert">{shareError}</p>
                {/if}
              </div>
            {/if}
          </div>
        {/if}
      </div>
    {/if}
    {#if isEditingTags}
      <form class="flex flex-wrap items-center gap-2" onsubmit={addTag}>
        <label class="sr-only" for="tag-{entry.id}">Add a tag</label>
        <input
          bind:this={tagInput}
          bind:value={draft}
          class="field h-9 w-44 text-sm pointer-coarse:h-11"
          autocomplete="off"
          disabled={entry.tags.length >= MAX_TAGS}
          id="tag-{entry.id}"
          list="tags-{entry.id}"
          maxlength={MAX_TAG_LENGTH}
          onkeydown={(event) => event.key === "Escape" && closeTags()}
          placeholder={entry.tags.length >= MAX_TAGS ? "5 tags at most" : "Add a tag"}
        />
        <datalist id="tags-{entry.id}">
          {#each suggestions as name (name)}
            <option value={name}></option>
          {/each}
        </datalist>
        <button class="btn btn-secondary btn-sm" disabled={isBusy || entry.tags.length >= MAX_TAGS} type="submit">Add</button>
        <button class="btn-text min-h-9 pointer-coarse:min-h-11" onclick={closeTags} type="button">Done</button>
      </form>
    {/if}
    {#if isKeyHintShown}
      <p class="text-sm text-ink-2" role="status">
        Reddit posts open with a Reddit key. Send this post from Reddit again to reopen it.
        <a class="link" href="/docs/get-a-key">Get a key</a>
      </p>
    {/if}
  </div>
  <div
    class="-mb-2 -ml-2.5 flex items-center gap-1 sm:row-start-1 sm:mb-0 sm:ml-0 sm:-mr-2 {entry.hasThumbnail
      ? 'col-start-2 sm:col-start-3'
      : 'col-start-1 sm:col-start-2'}"
  >
    <!-- On phones the title opens the entry, which leaves room for it. -->
    <button class="btn btn-secondary btn-sm max-sm:hidden" aria-hidden="true" tabindex="-1" onclick={open} type="button">Open</button>
    <button
      class="btn-icon"
      class:text-accent={entry.pinnedAt !== null}
      aria-label="Pin {entry.title}"
      aria-pressed={entry.pinnedAt !== null}
      disabled={isBusy}
      onclick={() => onupdate(entry.id, { pinned: entry.pinnedAt === null })}
      title={entry.pinnedAt === null ? "Pin to the top" : "Unpin"}
      type="button"
    >
      {#if entry.pinnedAt === null}
        <PushPinRegular size={20} aria-hidden="true" />
      {:else}
        <PushPinFill size={20} aria-hidden="true" />
      {/if}
    </button>
    <button
      bind:this={tagButton}
      class="btn-icon"
      aria-expanded={isEditingTags}
      aria-label="Tags for {entry.title}"
      onclick={() => (isEditingTags ? closeTags() : editTags())}
      title="Tags"
      type="button"
    >
      {#if entry.tags.length > 0}
        <TagFill size={20} aria-hidden="true" />
      {:else}
        <Tag size={20} aria-hidden="true" />
      {/if}
    </button>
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

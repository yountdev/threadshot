<script lang="ts">
  import CaretDown from "phosphor-svelte/lib/CaretDown";
  import ClipboardText from "phosphor-svelte/lib/ClipboardText";
  import { onMount } from "svelte";

  import { account, errorMessage, type HistoryEntry } from "../lib/account.svelte";
  import { credentials } from "../lib/credentials.svelte";
  import { orderEntries } from "../lib/historyList";
  import { HistoryRemoval } from "../lib/historyRemoval.svelte";
  import { editorTargetInText, mastodonTargetInText } from "../lib/links";
  import HistoryItem from "./account/HistoryItem.svelte";
  import UndoToast from "./account/UndoToast.svelte";
  import PasteHint from "./PasteHint.svelte";
  import Start from "./Start.svelte";
  import TryMastodon from "./TryMastodon.svelte";
  import Spinner from "./ui/Spinner.svelte";

  const RECENT = 8;
  const SETUP_HASHES = new Set(["x", "key", "no-key", "shortcut", "extension", "bookmark"]);

  let link = $state("");
  let linkError = $state("");
  // A link no site claims may still be a post on a Mastodon server.
  let mastodonTry = $state<string | null>(null);
  let entries = $state<HistoryEntry[]>([]);
  let knownTags = $state<string[]>([]);
  let hasMore = $state(false);
  let isLoaded = $state(false);
  let loadFailed = $state(false);
  let isBusy = $state(false);
  let error = $state("");
  let historyEnabled = $state(true);
  let isUnavailable = $state(false);
  // Links to "/#no-key" and the like open the one-tap setup.
  let isSetupOpen = $state(SETUP_HASHES.has(location.hash.slice(1)));

  onMount(() => {
    const stop = account.onChange((user) => {
      isUnavailable = account.isAvailable === false;
      if (user) {
        clearReloadFlag();
        historyEnabled = user.historyEnabled;
        if (!isLoaded) {
          load();
        }
      } else if (account.isAvailable) {
        reloadAsGuest();
      }
    });
    account.load();
    const stopListening = removal.listen();
    return () => {
      stop();
      stopListening();
    };
  });

  // The session ended, so the server renders the guest home. Reload once only.
  const RELOAD_KEY = "threadshot.homeReloaded";
  const reloadAsGuest = () => {
    try {
      if (sessionStorage.getItem(RELOAD_KEY)) {
        return;
      }
      sessionStorage.setItem(RELOAD_KEY, "1");
    } catch {
      return;
    }
    location.reload();
  };
  const clearReloadFlag = () => {
    try {
      sessionStorage.removeItem(RELOAD_KEY);
    } catch {
      // Storage blocked; nothing to clear.
    }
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

  const load = async () => {
    loadFailed = false;
    await run(async () => {
      const page = await account.listExports(null);
      entries = orderEntries([...(page.pinned ?? []), ...page.exports]);
      knownTags = (page.tags ?? []).map((tag) => tag.name);
      hasMore = entries.length > RECENT || page.next !== null;
      isLoaded = true;
    });
    loadFailed = !isLoaded;
  };

  const update = async (id: string, change: { pinned?: boolean; tags?: string[] }) => {
    let saved = false;
    await run(async () => {
      const entry = await account.updateExport(id, change);
      entries = orderEntries(entries.map((item) => (item.id === id ? entry : item)));
      knownTags = [...new Set([...knownTags, ...entry.tags])];
      saved = true;
    });
    return saved;
  };

  const removal = new HistoryRemoval({
    get: () => entries,
    set: (next) => (entries = next),
    onError: (message) => (error = message),
  });

  // Reddit links open in the editor only with a Reddit key.
  const openLink = (text: string) => {
    linkError = "";
    mastodonTry = null;
    const target = editorTargetInText(text, location.host);
    if (!target) {
      mastodonTry = mastodonTargetInText(text)?.path ?? null;
      linkError = mastodonTry
        ? "Threadshot doesn't know that site."
        : text.trim()
          ? "That does not look like a link to a post on X, Reddit, Hacker News, Bluesky or Mastodon."
          : "Paste a link to a post on X, Reddit, Hacker News, Bluesky or Mastodon first.";
      return false;
    }
    if (target.platform === "reddit" && credentials.value === null) {
      linkError = "Reddit links need a Reddit key. Or send the post from Reddit in one tap, set up below.";
      isSetupOpen = true;
      return false;
    }
    location.href = target.path;
    return true;
  };

  const submit = (event: SubmitEvent) => {
    event.preventDefault();
    openLink(link);
  };

  const onPaste = (event: ClipboardEvent) => {
    const text = event.clipboardData?.getData("text") ?? "";
    if (editorTargetInText(text, location.host) || mastodonTargetInText(text)) {
      event.preventDefault();
      link = text;
      openLink(text);
    }
  };

  const canReadClipboard = Boolean(navigator.clipboard?.readText);
  const pasteFromClipboard = async () => {
    try {
      link = await navigator.clipboard.readText();
    } catch {
      linkError = "Your browser did not allow reading the clipboard. Paste the link into the field instead.";
      return;
    }
    openLink(link);
  };
</script>

<div class="mx-auto grid max-w-[1280px] gap-12 px-4 py-10 md:py-16 lg:grid-cols-[minmax(0,5fr)_minmax(0,7fr)] lg:gap-16 lg:px-8">
  <section class="flex min-w-0 flex-col gap-6" aria-labelledby="new-image">
    <h1 id="new-image" class="heading text-4xl leading-[1.02] sm:text-5xl">New image</h1>
    <form class="panel flex flex-col gap-3 p-4 sm:p-5" onsubmit={submit} novalidate>
      <label class="font-semibold" for="home-link">Paste a link from X, Reddit, Hacker News, Bluesky or Mastodon</label>
      <input
        id="home-link"
        class="field"
        aria-describedby={linkError ? "home-link-error" : undefined}
        aria-invalid={linkError ? true : undefined}
        autocapitalize="off"
        autocomplete="off"
        bind:value={link}
        inputmode="url"
        onpaste={onPaste}
        placeholder="https://x.com/username/status/…"
        spellcheck="false"
        type="text"
      />
      {#if linkError}
        <p id="home-link-error" class="text-sm font-medium text-accent" role="alert">{linkError}</p>
        {#if mastodonTry}
          <TryMastodon path={mastodonTry} />
        {/if}
      {/if}
      <div class="flex flex-col gap-3 sm:flex-row">
        <button class="btn btn-primary sm:flex-1" type="submit">Generate</button>
        {#if canReadClipboard}
          <button class="btn btn-secondary sm:flex-1" onclick={pasteFromClipboard} type="button">
            <ClipboardText size={20} weight="bold" aria-hidden="true" />
            Paste
          </button>
        {/if}
      </div>
      <PasteHint />
    </form>

    <section class="box">
      <button
        class="block-control block-header flex min-h-12 w-full items-center justify-between gap-3 px-5 text-left"
        aria-controls="setup-panel"
        aria-expanded={isSetupOpen}
        onclick={() => (isSetupOpen = !isSetupOpen)}
        type="button"
      >
        Send posts in one tap
        <span class={["accordion-caret", isSetupOpen && "rotate-180"]}>
          <CaretDown size={18} weight="bold" aria-hidden="true" />
        </span>
      </button>
      <div id="setup-panel" class="accordion-panel" data-open={isSetupOpen || undefined} inert={!isSetupOpen}>
        <div class="accordion-clip">
          <div class="px-5 pb-5">
            <p class="text-sm text-ink-2">
              A bookmark, Siri Shortcut or browser extension sends the post you're
              reading straight here, with no copying.
            </p>
            <Start isSetupOnly />
          </div>
        </div>
      </div>
    </section>
  </section>

  <section class="flex min-w-0 flex-col gap-6" aria-labelledby="home-history">
    <div class="flex items-baseline justify-between gap-4">
      <h2 id="home-history" tabindex="-1" class="heading text-4xl leading-[1.02] focus:outline-none sm:text-5xl">
        History
      </h2>
      {#if hasMore}
        <a class="link shrink-0" href="/history">See all</a>
      {/if}
    </div>

    <UndoToast {removal} />

    {#if !historyEnabled}
      <p class="panel p-4 sm:p-5" role="status">
        History is off, so new images aren't kept.
        <a class="link" href="/account#editor">Turn it on in settings</a>.
      </p>
    {/if}

    {#if isUnavailable && !isLoaded}
      <p class="panel p-4 sm:p-5 text-ink-2" role="status">Accounts are unavailable right now. Try again later.</p>
    {:else if loadFailed}
      <div class="panel flex flex-col items-start gap-4 p-4 sm:p-5" role="alert">
        <p>{error}</p>
        <button class="btn btn-secondary btn-sm" disabled={isBusy} onclick={load} type="button">Try again</button>
      </div>
    {:else if !isLoaded}
      <p class="flex items-center gap-3 text-ink-2" role="status"><Spinner />Loading history…</p>
    {:else if entries.length === 0}
      {#if historyEnabled}
        <p class="panel p-4 sm:p-5 text-ink-2">
          Images you make show up here, so you can open them again with the same
          settings.
        </p>
      {/if}
    {:else}
      <ul class="panel">
        {#each entries.slice(0, RECENT) as entry (entry.id)}
          <HistoryItem {entry} {isBusy} {knownTags} onremove={removal.remove} onupdate={update} showDay />
        {/each}
      </ul>
    {/if}

    {#if error && !loadFailed}
      <p class="panel sticky bottom-4 border-accent p-4 font-semibold" role="alert">{error}</p>
    {/if}
  </section>
</div>

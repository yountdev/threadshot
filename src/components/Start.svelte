<script lang="ts">
  import CaretDown from "phosphor-svelte/lib/CaretDown";
  import ClipboardText from "phosphor-svelte/lib/ClipboardText";

  import type { Snippet } from "svelte";

  import { credentials } from "../lib/credentials.svelte";
  import {
    detectDevice,
    extensionBrowserFor,
    methodsFor,
    type ExtensionBrowser,
    type SendMethod,
  } from "../lib/device";
  import { editorTargetInText, mastodonTargetInText } from "../lib/links";
  import { PLATFORM_NAMES, type Platform } from "../lib/platforms";
  import { radioGroupKeys, radioTabIndex } from "../lib/radioKeys";
  import Connect from "./Connect.svelte";
  import PasteHint from "./PasteHint.svelte";
  import SendSteps, { type CopyState, type CopyTarget, type InstallTool } from "./SendSteps.svelte";
  import TryMastodon from "./TryMastodon.svelte";
  import Segmented from "./ui/Segmented.svelte";

  // The Chrome, Edge and Firefox extensions are not in their stores yet, so
  // they come from the repository's latest release.
  const BETA_EXTENSIONS = {
    chrome: { name: "Chrome", page: "chrome://extensions" },
    edge: { name: "Edge", page: "edge://extensions" },
    firefox: { name: "Firefox", page: "about:debugging#/runtime/this-firefox" },
  } as const;
  const extensionBrowser = extensionBrowserFor(navigator.userAgent);

  const METHODS: Record<SendMethod, { tab: string; title: string }> = {
    shortcut: { tab: "Siri Shortcut", title: "Siri Shortcut" },
    extension: { tab: "Browser extension", title: "Browser extension" },
    bookmark: { tab: "Bookmark", title: "Browser bookmark" },
  };

  // The extension option picks a browser, starting with the visitor's own.
  const EXTENSION_CHOICES: { value: ExtensionBrowser; text: string }[] = [
    { value: "safari", text: "Safari" },
    { value: "chrome", text: "Chrome" },
    { value: "edge", text: "Edge" },
    { value: "firefox", text: "Firefox" },
  ];
  let extensionChoice = $state<ExtensionBrowser>(extensionBrowser);

  // On the signed-in home, only the one-tap setup shows; it has its own link box.
  let { isSetupOnly = false }: { isSetupOnly?: boolean } = $props();

  const device = detectDevice();
  const methods = methodsFor(device);

  // Links to "/#no-key" (from the key form, the guide, error screens) open the
  // method that fits this device. A saved key means this visitor uses it.
  let method = $state(methods[0]);
  let isUsingKey = $state(credentials.value !== null);

  // Which site the visitor is sending from. The home page preview follows it.
  const PLATFORMS = Object.keys(PLATFORM_NAMES) as Platform[];
  // X comes first, unless a saved Reddit key says this visitor uses Reddit.
  let platform = $state<Platform>(credentials.value ? "reddit" : "x");
  const site = $derived(PLATFORM_NAMES[platform]);
  const platformIndex = $derived(PLATFORMS.indexOf(platform));
  // The key form closes the methods on the Reddit side only.
  const showMethods = $derived(platform !== "reddit" || !isUsingKey);
  // Only the bookmark and the beta extensions run on Hacker News and bsky.app.
  const available = $derived(
    platform === "hn" || platform === "bsky"
      ? methods.filter((id) => id !== "shortcut")
      : methods
  );
  const shownMethod = $derived(available.includes(method) ? method : available[0]);
  // The Safari extension runs only on Reddit and X.
  const extensionChoices = $derived(
    platform === "hn" || platform === "bsky"
      ? EXTENSION_CHOICES.filter(({ value }) => value !== "safari")
      : EXTENSION_CHOICES
  );
  $effect(() => {
    if (!extensionChoices.some(({ value }) => value === extensionChoice)) extensionChoice = "chrome";
  });
  const shownBeta = $derived(extensionChoice === "safari" ? null : BETA_EXTENSIONS[extensionChoice]);

  $effect(() => {
    document.body.dataset.platform = platform;
  });

  // On the guest home the one-tap setup folds away under the link box, except
  // for Reddit, where it is the way in without a key.
  let isOneTapOpen = $state(false);
  let methodHeading = $state<HTMLElement>();

  const readHash = () => {
    const hash = window.location.hash.slice(1);
    if (hash === "x" || hash === "hn" || hash === "bsky" || hash === "mastodon") {
      platform = hash;
      return;
    }
    if (hash === "key") {
      platform = "reddit";
      isUsingKey = true;
    } else if (hash === "no-key" || Object.hasOwn(METHODS, hash)) {
      platform = "reddit";
      method = hash === "no-key" ? methods[0] : (hash as SendMethod);
      isUsingKey = false;
      isOneTapOpen = true;
    }
  };
  readHash();

  const clearHash = () =>
    history.replaceState(null, "", window.location.pathname);

  const choosePlatform = (next: Platform) => {
    platform = next;
    clearHash();
  };

  const chooseMethod = (next: SendMethod) => {
    method = next;
    isUsingKey = false;
    clearHash();
    // The chosen link leaves the list, so focus moves to the new heading.
    requestAnimationFrame(() => methodHeading?.focus());
  };

  const toggleKey = () => {
    isUsingKey = !isUsingKey;
    clearHash();
  };

  $effect(() => {
    window.addEventListener("hashchange", readHash);
    return () => window.removeEventListener("hashchange", readHash);
  });

  let installTool = $state<InstallTool>("curl");
  let copyState = $state<CopyState>(null);
  let copyTimer: ReturnType<typeof setTimeout> | undefined;

  const copy = async (what: CopyTarget, text: string) => {
    let result: "copied" | "failed" = "copied";
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      result = "failed";
    }
    clearTimeout(copyTimer);
    copyState = { what, result };
    copyTimer = setTimeout(() => (copyState = null), 2000);
  };

  let link = $state("");
  let error = $state("");

  const isConnected = $derived(credentials.value !== null);

  const NOT_A_LINK = "That does not look like a link to a post on X, Reddit, Hacker News, Bluesky or Mastodon.";

  // Where a pasted link opens in the editor, or an error to show.
  const editorUrlFor = (value: string): { url: string } | { error: string } => {
    const target = editorTargetInText(value, window.location.host);
    return target ? { url: target.path } : { error: NOT_A_LINK };
  };

  const go = (event: SubmitEvent) => {
    event.preventDefault();
    error = "";
    const value = link.trim();
    if (!value) {
      error = "Paste a link to a post first.";
      return;
    }
    const result = editorUrlFor(value);
    if ("error" in result) {
      error = result.error;
      return;
    }
    window.location.href = result.url;
  };

  // X, Hacker News, Bluesky and Mastodon posts need no key, so their link
  // field is always there. Any post link works in it, whichever site is picked.
  let postLink = $state("");
  let postLinkError = $state("");
  // A link no site claims may still be a post on a Mastodon server.
  let mastodonTry = $state<string | null>(null);

  const offerMastodon = (text: string) => {
    mastodonTry = mastodonTargetInText(text)?.path ?? null;
    return mastodonTry !== null;
  };

  const postPathIn = (text: string) => {
    const target = editorTargetInText(text, window.location.host);
    return target && target.platform !== "reddit" ? target.path : null;
  };

  const goToPost = (event: SubmitEvent) => {
    event.preventDefault();
    postLinkError = "";
    const path = postPathIn(postLink);
    if (!path) {
      postLinkError = offerMastodon(postLink)
        ? "Threadshot doesn't know that site."
        : postLink.trim()
          ? `That does not look like a link to a post on ${site}.`
          : `Paste a link to a post on ${site} first.`;
      return;
    }
    window.location.href = path;
  };

  // Pasting a link is enough; there is nothing else to fill in.
  const goOnPaste = (event: ClipboardEvent) => {
    const text = event.clipboardData?.getData("text") ?? "";
    const path = postPathIn(text);
    if (path) {
      event.preventDefault();
      window.location.href = path;
    } else if (offerMastodon(text)) {
      postLinkError = "Threadshot doesn't know that site.";
    }
  };

  // One tap where the browser allows reading the clipboard.
  const canReadClipboard = Boolean(navigator.clipboard?.readText);
  const pasteFromClipboard = async () => {
    postLinkError = "";
    let text: string;
    try {
      text = await navigator.clipboard.readText();
    } catch {
      postLinkError = "Your browser did not allow reading the clipboard. Paste the link into the field instead.";
      return;
    }
    postLink = text;
    const path = postPathIn(text);
    if (path) {
      window.location.href = path;
    } else if (offerMastodon(text)) {
      postLinkError = "Threadshot doesn't know that site.";
    } else {
      postLinkError = `The clipboard does not hold a link to a post on ${site}. Copy one first.`;
    }
  };
</script>

<!-- Panels stay mounted so changing them can animate. Inert keeps a closed one
     out of the tab order. -->
{#snippet panel(id: string, isOpen: boolean, content: Snippet)}
  <div
    id="{id}-panel"
    class="accordion-panel"
    data-open={isOpen || undefined}
    inert={!isOpen}
  >
    <div class="accordion-clip">
      {@render content()}
    </div>
  </div>
{/snippet}

{#snippet keyForm()}
  <Connect isEmbedded />

  <!-- The link field appears once a key is saved, so the key form is the only
       step until then. -->
  {#if isConnected}
    <form class="flex flex-col gap-3" onsubmit={go} novalidate>
      <label class="font-semibold" for="url-input">
        Reddit or X post link
      </label>
      <input
        id="url-input"
        class="field"
        aria-describedby={error ? "url-error" : undefined}
        aria-invalid={error ? true : undefined}
        autocapitalize="off"
        autocomplete="off"
        bind:value={link}
        inputmode="url"
        placeholder="https://www.reddit.com/r/woodworking/comments/…"
        spellcheck="false"
        type="text"
      />
      {#if error}
        <p id="url-error" class="text-sm font-medium text-accent" role="alert">
          {error}
        </p>
      {/if}
      <button class="btn btn-primary self-start" type="submit">
        Generate screenshot
      </button>
      <PasteHint />
    </form>
  {/if}
{/snippet}

{#snippet methodsSection()}
  {@const others = available.filter((id) => id !== shownMethod)}
  <div
    class={[
      "flex flex-col gap-4",
      isSetupOnly && "mt-2",
      !isSetupOnly && platform === "reddit" && "panel p-4 sm:p-5",
    ]}
  >
    <div class="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
      <h2 bind:this={methodHeading} class="heading text-xl outline-none" tabindex="-1">
        {METHODS[shownMethod].title}
      </h2>
      {#if shownMethod === methods[0] && others.length > 0}
        <span class="text-sm text-ink-2">Best for this device</span>
      {/if}
    </div>
    {#if shownMethod === "extension"}
      <Segmented class="w-fit" label="Browser" options={extensionChoices} bind:value={extensionChoice} />
    {/if}
    <SendSteps
      method={shownMethod}
      {device}
      {platform}
      betaExtension={shownBeta}
      bind:installTool
      {copyState}
      oncopy={copy}
    />
    {#if others.length > 0}
      <p class="flex flex-wrap items-center gap-x-4 border-t border-line pt-1 text-sm text-ink-2">
        Other ways:
        {#each others as id (id)}
          <button class="btn-text" onclick={() => chooseMethod(id)} type="button">
            {METHODS[id].tab}
          </button>
        {/each}
      </p>
    {/if}
  </div>
{/snippet}

{#snippet postLinkSection()}
  <section class="panel @container p-4 sm:p-5">
    <form class="flex flex-col gap-3" onsubmit={goToPost} novalidate>
      <label class="heading text-2xl" for="x-url-input">Paste a link from {site}</label>
      <p class="-mt-1 text-sm text-ink-2">
        Any public post works, with no key or account. Pasting a link opens it.
      </p>
      <div class="flex flex-col gap-3 @sm:flex-row">
        <input
          id="x-url-input"
          onpaste={goOnPaste}
          class="field min-w-0 @sm:flex-1"
          aria-describedby={postLinkError ? "x-url-error" : undefined}
          aria-invalid={postLinkError ? true : undefined}
          autocapitalize="off"
          autocomplete="off"
          bind:value={postLink}
          inputmode="url"
          placeholder={platform === "hn"
            ? "https://news.ycombinator.com/item?id=…"
            : platform === "bsky"
              ? "https://bsky.app/profile/…/post/…"
              : platform === "mastodon"
                ? "https://mastodon.social/@username/…"
                : "https://x.com/username/status/…"}
          spellcheck="false"
          type="text"
        />
        <button class="btn btn-primary" type="submit">Generate</button>
        {#if canReadClipboard}
          <button
            class="btn btn-secondary"
            onclick={pasteFromClipboard}
            type="button"
          >
            <ClipboardText size={20} weight="bold" aria-hidden="true" />
            Paste
          </button>
        {/if}
      </div>
      {#if postLinkError}
        <p id="x-url-error" class="text-sm font-medium text-accent" role="alert">
          {postLinkError}
        </p>
        {#if mastodonTry}
          <TryMastodon path={mastodonTry} />
        {/if}
      {/if}
      <PasteHint />
    </form>
    <p class="mt-4 text-sm text-ink-2">
      Or <a class="link" href="/generate?sample={platform}">try a sample post from {site}</a>.
    </p>
  </section>
{/snippet}

<div class={["flex flex-col gap-3", isSetupOnly ? "mt-4" : "mt-8"]}>
  <div class="flex flex-wrap items-center gap-2">
    <span id="platform-label" class="mr-1 text-sm font-semibold">Send from</span>
    <div
      class="flex flex-wrap gap-2"
      aria-labelledby="platform-label"
      {@attach radioGroupKeys}
      role="radiogroup"
    >
      {#each PLATFORMS as value, index (value)}
        <button
          class="platform-chip"
          aria-checked={platform === value}
          onclick={() => choosePlatform(value)}
          role="radio"
          tabindex={radioTabIndex(index, platformIndex)}
          type="button"
        >
          {PLATFORM_NAMES[value]}
        </button>
      {/each}
    </div>
  </div>

  {#if platform === "reddit"}
    {#if showMethods}
      {@render methodsSection()}
    {/if}

    <section class="box">
      <button
        class="block-control block-header flex min-h-12 w-full items-center justify-between gap-3 px-5 text-left"
        aria-controls="key-panel"
        aria-expanded={isUsingKey}
        onclick={toggleKey}
        type="button"
      >
        I have a Reddit key
        <span class={["accordion-caret", isUsingKey && "rotate-180"]}>
          <CaretDown size={18} weight="bold" aria-hidden="true" />
        </span>
      </button>
      {#snippet keyContent()}
        <div class="flex flex-col gap-4 px-5 pb-5">
          {@render keyForm()}
        </div>
      {/snippet}
      {@render panel("key", isUsingKey, keyContent)}
    </section>

    {#snippet fasterLine()}
      <p class="text-sm text-ink-2">
        For a faster experience,
        <a class="link" href="/docs/get-a-key">request a key from Reddit</a>.
      </p>
    {/snippet}
    {@render panel("faster", !isUsingKey, fasterLine)}
  {:else if isSetupOnly}
    {#if platform === "mastodon"}
      <!-- Nothing runs on Mastodon to send a post in one tap; links work. -->
      <p class="text-sm text-ink-2">
        Paste a link to a Mastodon post in the box above. Any server works.
      </p>
    {:else}
      {@render methodsSection()}
    {/if}
  {:else}
    {@render postLinkSection()}
    {#if platform !== "mastodon"}
      <section class="box">
        <button
          class="block-control block-header flex min-h-12 w-full items-center justify-between gap-3 px-5 text-left"
          aria-controls="one-tap-panel"
          aria-expanded={isOneTapOpen}
          onclick={() => (isOneTapOpen = !isOneTapOpen)}
          type="button"
        >
          Send posts from {site} in one tap
          <span class={["accordion-caret", isOneTapOpen && "rotate-180"]}>
            <CaretDown size={18} weight="bold" aria-hidden="true" />
          </span>
        </button>
        {#snippet oneTapContent()}
          <div class="px-5 pb-5">
            {@render methodsSection()}
          </div>
        {/snippet}
        {@render panel("one-tap", isOneTapOpen, oneTapContent)}
      </section>
    {/if}
  {/if}
</div>

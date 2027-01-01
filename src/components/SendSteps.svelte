<script lang="ts" module>
  export type InstallTool = keyof typeof INSTALL_COMMANDS;
  export type CopyTarget = "command" | "bookmark";
  export type CopyState = { what: CopyTarget; result: "copied" | "failed" } | null;

  const INSTALL_COMMANDS = {
    curl: "curl -fsSL https://threadshot.app/extension.sh | sh",
    git: `git clone ${__REPOSITORY__.cloneUrl} && cd threadshot && npm run build:extensions && build/extensions/safari/install.sh`,
  };
</script>

<script lang="ts">
  import BookmarkSimple from "./icons/BookmarkSimple.svelte";
  import Check from "./icons/Check.svelte";
  import Copy from "./icons/Copy.svelte";
  import DownloadSimple from "./icons/DownloadSimple.svelte";
  import Export from "./icons/Export.svelte";

  import type { Snippet } from "svelte";

  import { createAnnouncer } from "../lib/announcer.svelte";
  import { bookmarkletHref } from "../lib/bookmarklet";
  import type { Device, SendMethod } from "../lib/device";
  import { PLATFORM_NAMES, type Platform } from "../lib/platforms";
  import LiveRegion from "./ui/LiveRegion.svelte";
  import Segmented from "./ui/Segmented.svelte";

  interface BetaExtension {
    name: string;
    page: string;
  }

  // The install tool and copy feedback are kept by the page, so they survive
  // this component remounting when the site changes.
  let {
    method,
    device,
    platform,
    betaExtension,
    installTool = $bindable("curl"),
    copyState,
    oncopy,
  }: {
    method: SendMethod;
    device: Device;
    platform: Platform;
    betaExtension: BetaExtension | null;
    installTool?: InstallTool;
    copyState: CopyState;
    oncopy: (what: CopyTarget, text: string) => void;
  } = $props();

  const site = $derived(PLATFORM_NAMES[platform]);
  const INSTALL_TOOLS = [
    { value: "curl", text: "curl" },
    { value: "git", text: "git clone" },
  ] as const;
  const INSTALL_GUIDE = "/docs/install-extension";

  const installCommand = $derived(INSTALL_COMMANDS[installTool]);
  const bookmark = bookmarkletHref(window.location.origin);

  const announcer = createAnnouncer();
  const copyResult = (what: CopyTarget) => (copyState?.what === what ? copyState.result : null);

  $effect(() => {
    if (copyState) {
      announcer.announce(copyState.result === "copied" ? "Copied" : "Couldn't copy");
    }
  });
</script>

{#snippet step(number: number, content: Snippet)}
  <li class="flex items-baseline gap-3">
    <span class="heading text-2xl leading-none tabular-nums">{number}</span>
    <span>{@render content()}</span>
  </li>
{/snippet}

{#snippet shortcutSteps()}
  {#if device === "ios"}
    <a class="btn btn-primary self-start" href="/threadshot.shortcut">
      <Export size={20} aria-hidden="true" />
      Add the Shortcut
    </a>
  {:else}
    <div class="flex flex-col gap-1">
      <p class="font-semibold">Open this page on your iPhone or iPad to add it.</p>
      <p class="text-sm text-ink-2">
        Or
        <a class="link" href="/threadshot.shortcut" download>download the Shortcut</a>
        anyway.
      </p>
    </div>
  {/if}
  {#if platform === "x"}
    <ol class="flex flex-col gap-3">
      {#snippet shareFromX()}
        In the X app, tap Share on a post and choose Threadshot.
      {/snippet}
      {#snippet runWithCopiedLink()}
        Or copy a post's link and run Threadshot from your Home Screen, a
        widget, Siri or the Action button. No Share sheet needed.
      {/snippet}
      {@render step(1, shareFromX)}
      {@render step(2, runWithCopiedLink)}
    </ol>
  {:else}
    <ol class="flex flex-col gap-3">
      {#snippet allowScripts()}
        In Settings, go to Shortcuts, then Advanced, and turn on Allow Running
        Scripts.
      {/snippet}
      {#snippet share()}
        In Safari, tap Safari's Share button on a post and choose Threadshot.
      {/snippet}
      {@render step(1, allowScripts)}
      {@render step(2, share)}
    </ol>
  {/if}
  <p class="text-sm text-ink-2">
    <span class="font-semibold text-ink">Express Mode</span> skips the editor and opens the Share
    sheet with the image. Make a key in <a class="link" href="/account#shortcut">Settings</a> (it needs a free
    account), paste it at the top of the shortcut and turn on Express Mode. The image uses the
    default style, or a style code pasted beside the key.
    <a class="link" href="/docs/express-mode">Set up Express Mode</a>
  </p>
{/snippet}

{#snippet betaExtensionSteps(browser: BetaExtension)}
  <a class="btn btn-primary self-start" href={__REPOSITORY__.releasesUrl} rel="noopener">
    <DownloadSimple size={20} aria-hidden="true" />
    Download for {browser.name}
  </a>
  <ol class="flex flex-col gap-3">
    {#snippet download()}
      Download the {browser.name} zip from the latest release{browser.name === "Firefox" ? "." : ", then unzip it."}
    {/snippet}
    {#snippet load()}
      {#if browser.name === "Firefox"}
        Open <code class="font-mono text-sm wrap-anywhere">{browser.page}</code>, click Load Temporary
        Add-on and choose the zip.
      {:else}
        Open <code class="font-mono text-sm">{browser.page}</code>, turn on Developer mode, click
        Load unpacked and choose the folder.
      {/if}
    {/snippet}
    {#snippet use()}
      Click Threadshot in the toolbar on any {site} post.
    {/snippet}
    {@render step(1, download)}
    {@render step(2, load)}
    {@render step(3, use)}
  </ol>
  <p class="text-sm text-ink-2">
    {browser.name === "Firefox"
      ? "Beta. Until it is signed by Mozilla, Firefox removes it when it restarts."
      : "Beta. Not in the store yet, so keep the folder where it is."}
    <a class="link" href={INSTALL_GUIDE}>Install guide</a>
  </p>
{/snippet}

{#snippet extensionSteps()}
  {#if betaExtension}
    {@render betaExtensionSteps(betaExtension)}
  {:else}
    <Segmented
      class="w-fit"
      label="Install with"
      options={INSTALL_TOOLS}
      bind:value={installTool}
    />
    <div class="flex items-start gap-1 rounded-ui bg-canvas p-1 pl-3">
      <code class="min-w-0 flex-1 py-3 font-mono text-sm wrap-anywhere">
        {installCommand}
      </code>
      <button
        class="btn-icon"
        aria-label="Copy command"
        onclick={() => oncopy("command", installCommand)}
        type="button"
      >
        {#if copyResult("command") === "copied"}
          <Check size={18} aria-hidden="true" />
        {:else}
          <Copy size={18} aria-hidden="true" />
        {/if}
      </button>
    </div>
    <ol class="flex flex-col gap-3">
      {#snippet install()}
        Quit Safari and run this in Terminal.
      {/snippet}
      {#snippet enable()}
        Turn on Threadshot in Safari's Extensions settings, then click it on any
        {site} post.
      {/snippet}
      {@render step(1, install)}
      {@render step(2, enable)}
    </ol>
    <p class="text-sm text-ink-2">
      Needs Safari 27 and Full Disk Access for Terminal.
      <a class="link" href={INSTALL_GUIDE}>Install guide</a>
    </p>
  {/if}
{/snippet}

{#snippet bookmarkSteps()}
  {#snippet copyBookmarkButton(variant: "primary" | "secondary")}
    <button
      class={["btn self-start", variant === "primary" ? "btn-primary" : "btn-secondary"]}
      onclick={() => oncopy("bookmark", bookmark)}
      type="button"
    >
      {#if copyResult("bookmark") === "copied"}
        <Check size={20} aria-hidden="true" />
        Copied
      {:else if copyResult("bookmark") === "failed"}
        <Copy size={20} aria-hidden="true" />
        Couldn't copy
      {:else}
        <Copy size={20} aria-hidden="true" />
        Copy bookmark code
      {/if}
    </button>
  {/snippet}

  {#if device === "android"}
    {@render copyBookmarkButton("primary")}
    <ol class="flex flex-col gap-3">
      {#snippet paste()}
        Save any page as a bookmark named Threadshot, with this code as its URL.
      {/snippet}
      {#snippet open()}
        On a {site} post, type Threadshot in the address bar and tap it.
      {/snippet}
      {@render step(1, paste)}
      {@render step(2, open)}
    </ol>
    {#if platform === "x"}
      <p class="text-sm text-ink-2">
        Using the X app? Add Threadshot to your Home screen from your
        browser's menu, then share posts to it from the X app.
      </p>
    {/if}
  {:else}
    <div class="flex flex-wrap items-center gap-2">
      <a
        class="btn btn-primary cursor-grab self-start active:cursor-grabbing"
        draggable="true"
        href={bookmark}
      >
        <BookmarkSimple size={20} aria-hidden="true" />
        Send to Threadshot
      </a>
      {@render copyBookmarkButton("secondary")}
    </div>
    <ol class="flex flex-col gap-3">
      {#snippet drag()}
        Drag this button to your bookmarks bar.
      {/snippet}
      {#snippet click()}
        Click it on any {site} post.
      {/snippet}
      {@render step(1, drag)}
      {@render step(2, click)}
    </ol>
    <p class="text-sm text-ink-2">
      Prefer not to drag? Copy the bookmark code and paste it as the URL of a new bookmark.
    </p>
    {#if device === "ios"}
      <p class="text-sm text-ink-2">For computers. Not compatible with mobile.</p>
    {/if}
  {/if}
{/snippet}

{#if method === "shortcut"}
  {@render shortcutSteps()}
{:else if method === "extension"}
  {@render extensionSteps()}
{:else}
  {@render bookmarkSteps()}
{/if}
<LiveRegion message={announcer.message} />

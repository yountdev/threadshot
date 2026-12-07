<script lang="ts">
  import Check from "phosphor-svelte/lib/Check";
  import CloudArrowUp from "phosphor-svelte/lib/CloudArrowUp";
  import Copy from "phosphor-svelte/lib/Copy";
  import DownloadSimple from "phosphor-svelte/lib/DownloadSimple";
  import Export from "phosphor-svelte/lib/Export";
  import FilmStrip from "phosphor-svelte/lib/FilmStrip";
  import LinkSimple from "phosphor-svelte/lib/LinkSimple";
  import { untrack } from "svelte";

  import { account } from "../../lib/account.svelte";
  import { animatedKind, canSaveVideoAsGif } from "../../lib/animated";
  import { editor, PREVIEW_ID } from "../../lib/editor.svelte";
  import { canShareFile, isTouchDevice } from "../../lib/exportFile";
  import { countBodyBlocks } from "../../lib/splitCapture";
  import { videoDuration } from "../../lib/videoDuration";
  import GifFrames from "../icons/GifFrames.svelte";
  import Spinner from "../ui/Spinner.svelte";
  import Switch from "../ui/Switch.svelte";
  import AltText from "./AltText.svelte";
  import type { EditorMedia } from "./media";

  let { canDownload, media }: { canDownload: boolean; media: EditorMedia[] } = $props();

  const isTouch = isTouchDevice();

  // Paragraphs are counted again whenever the preview's content changes.
  $effect(() => {
    void [editor.bodyLength, editor.postBody, editor.showTranslation, editor.showFullText];
    const preview = document.getElementById(PREVIEW_ID);
    const count = () => {
      editor.bodyBlocks = preview ? countBodyBlocks(preview) : 0;
    };
    count();
    if (!preview) {
      return;
    }
    const observer = new MutationObserver(count);
    observer.observe(preview, { childList: true, subtree: true });
    return () => observer.disconnect();
  });
  const shareLabel = $derived(editor.isSplitting ? `Share ${editor.splitParts} images` : "Share image");
  // Touch screens already share from the main button.
  const canShareImage =
    !isTouch && canShareFile(new File([], "threadshot.png", { type: "image/png" }));

  // An animated export plays exactly one GIF or video and shows no other
  // media, so with more showing, one has to be picked first.
  const moving = $derived(media.filter((item) => item.isVideo));
  const shownMedia = $derived(media.filter((item) => editor.isMediaShown(item.key)));
  const animatedItem = $derived(
    shownMedia.length === 1 && shownMedia[0].isVideo ? shownMedia[0] : undefined
  );
  const animatedLabel = $derived(
    animatedItem
      ? animatedKind(animatedItem).toUpperCase()
      : moving.every((item) => item.isGif)
        ? "GIF"
        : moving.some((item) => item.isGif)
          ? "GIF or MP4"
          : "MP4"
  );
  // GIF gets its own icon; MP4 and a mix of both keep the film strip.
  const AnimatedIcon = $derived(animatedLabel === "GIF" ? GifFrames : FilmStrip);
  let isPickingAnimated = $state(false);
  const hasMoving = $derived(moving.length > 0);
  // Checked again whenever someone signs in or out.
  $effect(() => {
    if (hasMoving) {
      // untrack: onChange reads account state synchronously.
      return untrack(() =>
        account.onChange(() => {
          editor.checkAnimated();
        })
      );
    }
  });

  const exportAnimated = () => {
    if (editor.animatedStatus === "signin") {
      account.openSheet("GIF and MP4 exports need an account. It's free.");
    } else if (animatedItem) {
      editor.downloadAnimated(animatedKind(animatedItem));
    } else {
      isPickingAnimated = !isPickingAnimated;
    }
  };

  // A short video can also go out as a GIF, once it's the one showing. When
  // the post's data has no length, it's read from the video file.
  let probedDurations = $state<Record<string, number | null>>({});
  $effect(() => {
    const item = animatedItem;
    if (!item || item.isGif || item.duration !== undefined || !item.video || item.key in probedDurations) {
      return;
    }
    probedDurations[item.key] = null;
    videoDuration(item.video).then((seconds) => {
      probedDurations[item.key] = seconds;
    });
  });
  const canSaveAsGif = $derived(
    animatedItem !== undefined &&
      canSaveVideoAsGif({
        ...animatedItem,
        duration: animatedItem.duration ?? probedDurations[animatedItem.key] ?? undefined,
      }) &&
      editor.animatedStatus === "available"
  );

  let isRenderingVideoGif = $state(false);
  const saveVideoAsGif = async () => {
    isRenderingVideoGif = true;
    try {
      await editor.downloadAnimated("gif", true);
    } finally {
      isRenderingVideoGif = false;
    }
  };

  const pickAnimated = (item: EditorMedia) => {
    editor.showOnlyMedia(item.key, media.map((other) => other.key));
    isPickingAnimated = false;
    editor.downloadAnimated(animatedKind(item));
  };
  const progressText = $derived(
    editor.animatedProgress === null
      ? "Rendering…"
      : `Rendering ${Math.round(editor.animatedProgress * 100)}%…`
  );

  // One live region for all export buttons, stepped so screen readers aren't flooded.
  const renderStatus = $derived(
    !editor.isDownloading
      ? ""
      : editor.animatedProgress === null
        ? "Rendering…"
        : `Rendering ${Math.floor(editor.animatedProgress * 4) * 25}%…`
  );
</script>

<!-- On small screens this sits between the preview and the options. -->
<span class="sr-only" role="status">{renderStatus}</span>
<div class="flex gap-2">
  <button
    class="btn btn-primary min-w-0 flex-1"
    disabled={!canDownload || editor.isDownloading}
    onclick={() => editor.download()}
    type="button"
  >
    {#if editor.isDownloading && editor.animatedProgress === null}
      <Spinner />
      Rendering…
    {:else if isTouch}
      <Export size={20} weight="bold" aria-hidden="true" />
      {shareLabel}
    {:else}
      <DownloadSimple size={20} weight="bold" aria-hidden="true" />
      {editor.isSplitting ? `Download ${editor.splitParts} PNGs` : "Download PNG"}
    {/if}
  </button>
  {#if canShareImage}
    <button
      class="btn btn-secondary shrink-0 px-0 size-11"
      aria-label={shareLabel}
      disabled={!canDownload || editor.isDownloading}
      onclick={() => editor.download(true)}
      title={shareLabel}
      type="button"
    >
      <Export size={20} weight="bold" aria-hidden="true" />
    </button>
  {/if}
</div>

{#if editor.splitParts > 1}
  <!-- Long text reads better as a carousel than as one tall strip. -->
  <div class="mt-1">
    <Switch label="Split into {editor.splitParts} images" bind:checked={editor.splitLongPosts} />
    {#if editor.splitLongPosts}
      <p class="pb-1 text-sm text-ink-2">
        Breaks between paragraphs, for a carousel on X or Instagram.
      </p>
    {/if}
  </div>
{/if}

{#if moving.length}
  <!-- A short video can go out as an MP4 or a GIF, side by side. -->
  <div class="mt-2 flex gap-2">
    <button
      class="btn btn-secondary min-w-0 flex-1"
      aria-expanded={animatedItem ? undefined : isPickingAnimated}
      disabled={!canDownload || editor.isDownloading || editor.animatedStatus === "unavailable"}
      onclick={exportAnimated}
      type="button"
    >
      {#if editor.animatedStatus === "unavailable"}
        <AnimatedIcon size={20} weight="bold" aria-hidden="true" />
        {animatedLabel} export isn't available right now
      {:else if editor.animatedStatus === "signin"}
        <AnimatedIcon size={20} weight="bold" aria-hidden="true" />
        Sign in to {isTouch ? "share" : "download"} {animatedLabel}
      {:else if editor.animatedProgress !== null && !isRenderingVideoGif}
        <Spinner />
        {progressText}
      {:else}
        <AnimatedIcon size={20} weight="bold" aria-hidden="true" />
        {isTouch ? "Share" : "Download"} {animatedLabel}
      {/if}
    </button>
    {#if canSaveAsGif}
      <button
        class="btn btn-secondary min-w-0 flex-1"
        disabled={!canDownload || editor.isDownloading}
        onclick={saveVideoAsGif}
        type="button"
      >
        {#if isRenderingVideoGif && editor.animatedProgress !== null}
          <Spinner />
          {progressText}
        {:else}
          <GifFrames size={20} weight="bold" aria-hidden="true" />
          {isTouch ? "Share" : "Download"} GIF
        {/if}
      </button>
    {/if}
  </div>
  {#if isPickingAnimated && !animatedItem && editor.animatedStatus === "available"}
    <div class="box mt-2 p-4">
      <p class="text-sm text-ink-2">
        An animated export shows one GIF or video and no other pictures. Pick it:
      </p>
      <div class="grid grid-cols-4 gap-2 pt-2">
        {#each moving as item, index (item.key)}
          <button
            class="relative aspect-square cursor-pointer overflow-hidden rounded-ui border-2 border-line bg-canvas transition-colors duration-150 hover:border-accent active:border-accent-press"
            aria-label="{item.isGif ? 'GIF' : 'Video'} {index + 1}"
            onclick={() => pickAnimated(item)}
            type="button"
          >
            <img class="size-full object-cover" alt="" src={item.src} />
            <span
              class="absolute bottom-1 left-1 rounded-ui bg-black/60 px-1 text-xs font-semibold text-white"
            >
              {item.isGif ? "GIF" : "Video"}
            </span>
          </button>
        {/each}
      </div>
    </div>
  {/if}
{/if}

{#if editor.post && editor.alt}
  <button
    class="btn btn-secondary mt-2 w-full"
    disabled={!canDownload || editor.isDownloading || editor.isSharing || editor.isUploading}
    onclick={editor.getLink}
    type="button"
  >
    {#if editor.isSharing}
      <Spinner />
      Making your link…
    {:else}
      <LinkSimple size={20} weight="bold" aria-hidden="true" />
      {account.isSignedIn ? "Get a link" : "Sign in to get a link"}
    {/if}
  </button>
{/if}

{#if account.user?.isAdmin && editor.post}
  <button
    class="btn btn-secondary mt-2 w-full"
    disabled={!canDownload || editor.isDownloading || editor.isSharing || editor.isUploading}
    onclick={editor.uploadToPhotoService}
    type="button"
  >
    {#if editor.isUploading}
      <Spinner />
      Uploading…
    {:else}
      <CloudArrowUp size={20} weight="bold" aria-hidden="true" />
      Upload to photo service (Beta)
    {/if}
  </button>
  {#if editor.photoLink}
    <div class="mt-2 flex gap-2">
      <label class="sr-only" for="photo-link">Photo service link</label>
      <input
        id="photo-link"
        class="field min-w-0 flex-1 px-3 font-mono text-sm"
        readonly
        value={editor.photoLink}
        onfocus={(event) => event.currentTarget.select()}
      />
      <button
        class="btn btn-secondary shrink-0"
        onclick={async () => (editor.photoCopied = await editor.copyPhotoLink())}
        type="button"
      >
        {#if editor.photoCopied}
          <Check size={20} weight="bold" aria-hidden="true" />
          Copied
        {:else}
          <Copy size={20} weight="bold" aria-hidden="true" />
          Copy
        {/if}
      </button>
    </div>
  {/if}
{/if}

{#if canDownload && editor.alt}
  <AltText class="mt-2" text={editor.alt.text} />
{/if}

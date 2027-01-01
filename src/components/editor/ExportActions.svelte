<script lang="ts">
  import Check from "../icons/Check.svelte";
  import CloudArrowUp from "../icons/CloudArrowUp.svelte";
  import Copy from "../icons/Copy.svelte";
  import DownloadSimple from "../icons/DownloadSimple.svelte";
  import Export from "../icons/Export.svelte";
  import FilmStrip from "../icons/FilmStrip.svelte";
  import LinkSimple from "../icons/LinkSimple.svelte";
  import { untrack } from "svelte";

  import { account } from "../../lib/account.svelte";
  import { animatedKind, canSaveVideoAsGif, type AnimatedKind, type ExportKind } from "../../lib/animated";
  import { createAnnouncer } from "../../lib/announcer.svelte";
  import { editor, PREVIEW_CONTAINER_ID, PREVIEW_ID } from "../../lib/editor.svelte";
  import { canShareFile, isTouchDevice } from "../../lib/exportFile";
  import { hasRelevantSplitMutation, planSplit, showPart } from "../../lib/splitCapture";
  import { videoDuration } from "../../lib/videoDuration";
  import GifFrames from "../icons/GifFrames.svelte";
  import LiveRegion from "../ui/LiveRegion.svelte";
  import Segmented from "../ui/Segmented.svelte";
  import Spinner from "../ui/Spinner.svelte";
  import AltText from "./AltText.svelte";
  import type { EditorMedia } from "./media";

  let { canDownload, media }: { canDownload: boolean; media: EditorMedia[] } = $props();

  const isTouch = isTouchDevice();

  // The parts are measured again whenever the preview changes or resizes,
  // since the preview itself is swapped out when the frame goes on or off.
  // Exports change the page every frame while the preview stays the same.
  const isExporting = $derived(
    editor.isCapturingParts ||
      editor.isDownloading ||
      editor.isSharing ||
      editor.isUploading ||
      editor.animatedProgress !== null
  );
  $effect(() => {
    void canDownload;
    void editor.frameEnabled;
    const limit = editor.splitLimit;
    const canSplit = editor.canSplit;
    const showsPart = showsTextPart;
    const pick = editor.previewPart;
    if (isExporting) {
      return;
    }
    let frame = 0;
    let observed: Element[] = [];
    let restore: (() => void) | null = null;
    const restorePreview = () => {
      restore?.();
      restore = null;
    };
    editor.restoreSplitPreview = restorePreview;
    const resized = new ResizeObserver(() => schedule());
    const measure = () => {
      frame = 0;
      const preview = document.getElementById(PREVIEW_ID);
      // The card can grow inside a frame that keeps its size, so both are watched.
      const watched = [preview, preview?.querySelector(".ap")].filter((node): node is Element => Boolean(node));
      if (watched.length !== observed.length || watched.some((node, index) => node !== observed[index])) {
        resized.disconnect();
        for (const node of watched) {
          resized.observe(node);
        }
        observed = watched;
      }
      // Measured with the whole post showing.
      restorePreview();
      const plan = preview && canSplit ? planSplit(preview, limit) : null;
      editor.splitParts = plan ? plan.groups.length : 1;
      if (preview && plan && showsPart) {
        restore = showPart(preview, plan, Math.min(pick, plan.groups.length - 1));
      }
      // The preview's own changes aren't a reason to measure again.
      observer.takeRecords();
    };
    const schedule = () => {
      frame ||= requestAnimationFrame(measure);
    };
    const observer = new MutationObserver((records) => {
      if (hasRelevantSplitMutation(records)) {
        schedule();
      }
    });
    const container = document.getElementById(PREVIEW_CONTAINER_ID);
    if (container) {
      observer.observe(container, { childList: true, subtree: true, characterData: true });
    }
    measure();
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
      resized.disconnect();
      restorePreview();
      if (editor.restoreSplitPreview === restorePreview) {
        editor.restoreSplitPreview = null;
      }
    };
  });
  const shareLabel = $derived(editor.exportParts > 1 ? `Share ${editor.exportParts} images` : "Share image");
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
      })
  );

  // One export button; the format picks what it makes.
  const animatedFormats = $derived.by((): AnimatedKind[] => {
    if (animatedItem) {
      const kind = animatedKind(animatedItem);
      return kind === "mp4" && canSaveAsGif ? ["mp4", "gif"] : [kind];
    }
    const kinds = new Set(moving.map(animatedKind));
    return (["mp4", "gif"] as const).filter((kind) => kinds.has(kind));
  });
  const formatOptions = $derived([
    { value: "png" as ExportKind, text: "Image" },
    ...animatedFormats.map((kind) => ({ value: kind as ExportKind, text: kind.toUpperCase() })),
  ]);
  let chosenFormat = $state<ExportKind>("png");
  const format = $derived(
    chosenFormat !== "png" && animatedFormats.includes(chosenFormat) ? chosenFormat : "png"
  );
  const isAnimated = $derived(format !== "png");
  // While splitting, the preview shows the picked part as it will export.
  $effect(() => {
    editor.isImageFormat = !isAnimated;
  });
  const showsTextPart = $derived(editor.splitText && !editor.isSplittingPhotos && !isAnimated);
  const FormatIcon = $derived(
    format === "gif" ? GifFrames : format === "mp4" ? FilmStrip : isTouch ? Export : DownloadSimple
  );
  const verb = isTouch ? "Share" : "Download";
  const primaryLabel = $derived(
    format === "png"
      ? isTouch
        ? shareLabel
        : editor.exportParts > 3
          ? `Download ${editor.exportParts} PNGs as ZIP`
          : editor.exportParts > 1
            ? `Download ${editor.exportParts} PNGs`
          : "Download PNG"
      : editor.animatedStatus === "signin"
        ? `Sign in to ${verb.toLowerCase()} ${format.toUpperCase()}`
        : `${verb} ${format.toUpperCase()}`
  );
  $effect(() => {
    if (!isAnimated) {
      isPickingAnimated = false;
    }
  });

  const exportPrimary = () => {
    if (format === "png") {
      editor.download();
    } else if (editor.animatedStatus === "signin") {
      account.openSheet("GIF and MP4 exports need an account. It's free.");
    } else if (animatedItem) {
      editor.downloadAnimated(format, format === "gif" && !animatedItem.isGif);
    } else {
      isPickingAnimated = !isPickingAnimated;
    }
  };

  const pickerOpens = $derived(
    isAnimated && !animatedItem && editor.animatedStatus === "available"
  );
  const pickable = $derived(moving.filter((item) => animatedKind(item) === format));
  const pickAnimated = (item: EditorMedia) => {
    editor.showOnlyMedia(item.key, media.map((other) => other.key));
    isPickingAnimated = false;
    editor.downloadAnimated(animatedKind(item));
  };
  const pictureLayouts = [
    { value: "together", text: "All in one" },
    { value: "each", text: "One per picture" },
  ] as const;
  const textLayouts = $derived([
    { value: "one", text: "One image" },
    { value: "split", text: `${editor.splitParts} images` },
  ] as const);
  const canUpload = $derived(Boolean(account.user?.photoUploadEnabled && editor.post));

  const progressText = $derived(
    editor.animatedProgress === null
      ? "Rendering…"
      : `Rendering ${Math.round(editor.animatedProgress * 100)}%…`
  );

  // One live region for all export buttons, stepped so screen readers aren't flooded.
  const announcer = createAnnouncer();

  const renderStatus = $derived(
    !editor.isDownloading
      ? ""
      : editor.animatedProgress === null
        ? "Rendering…"
        : `Rendering ${Math.floor(editor.animatedProgress * 4) * 25}%…`
  );

  $effect(() => {
    if (renderStatus) {
      announcer.announce(renderStatus);
    }
  });

  $effect(() => {
    if (editor.isSharing) {
      announcer.announce("Making link…");
    }
  });

  $effect(() => {
    if (editor.isUploading) {
      announcer.announce("Uploading…");
    }
  });

  $effect(() => {
    if (isAnimated && editor.animatedStatus === "unavailable") {
      announcer.announce(`${format.toUpperCase()} export isn't available right now. Try again later.`);
    }
  });

  $effect(() => {
    if (editor.photoCopied) {
      announcer.announce("Copied");
    }
  });

  const copyPhoto = async () => {
    const wasCopied = editor.photoCopied;
    const copied = await editor.copyPhotoLink();
    editor.photoCopied = copied;
    if (!copied) {
      announcer.announce("Couldn't copy");
    } else if (wasCopied) {
      announcer.announce("Copied");
    }
  };
</script>

<!-- On small screens this sits between the preview and the options. -->
<LiveRegion message={announcer.message} />
{#if formatOptions.length > 1}
  <Segmented
    class="mb-2"
    label="Format"
    options={formatOptions} bind:value={() => format, (value) => (chosenFormat = value)}
    disabled={editor.isDownloading}
  />
{/if}
{#if editor.postMedia.length > 1 && !isAnimated}
  <!-- Several pictures can go out as a carousel, one picture on each image. -->
  <Segmented
    class="mb-2"
    label="Images"
    options={pictureLayouts}
    bind:value={() => (editor.splitPhotos ? "each" : "together"), (value) => (editor.splitPhotos = value === "each")}
    disabled={editor.isDownloading}
  />
{/if}
{#if editor.splitParts > 1 && !isAnimated && !editor.isSplittingPhotos}
  <!-- One tall image would shrink the text; split, it keeps its size. -->
  <Segmented
    class="mb-2"
    label="Long text"
    options={textLayouts}
    bind:value={() => (editor.splitText ? "split" : "one"), (value) => (editor.splitText = value === "split")}
    disabled={editor.isDownloading}
  />
{/if}
<div class="flex gap-2">
  <button
    class="btn btn-primary min-w-0 flex-1 overflow-hidden whitespace-nowrap tabular-nums"
    aria-controls={pickerOpens ? "animated-picker" : undefined}
    aria-expanded={pickerOpens ? isPickingAnimated : undefined}
    disabled={!canDownload ||
      editor.isDownloading ||
      (isAnimated && editor.animatedStatus === "unavailable")}
    onclick={exportPrimary}
    type="button"
  >
    {#if editor.isDownloading}
      <Spinner />
      {progressText}
    {:else}
      <FormatIcon class="shrink-0" size={20} aria-hidden="true" />
      <span class="truncate">{primaryLabel}</span>
    {/if}
  </button>
  {#if canShareImage && !isAnimated}
    <button
      class="btn btn-secondary shrink-0 px-0 size-11"
      aria-label={shareLabel}
      disabled={!canDownload || editor.isDownloading}
      onclick={() => editor.download(true)}
      title={shareLabel}
      type="button"
    >
      <Export size={20} aria-hidden="true" />
    </button>
  {/if}
</div>

{#if isAnimated && editor.animatedStatus === "unavailable"}
  <p class="pt-1 text-sm text-ink-2">
    {format.toUpperCase()} export isn't available right now. Try again later.
  </p>
{/if}

{#if isPickingAnimated && !animatedItem && editor.animatedStatus === "available"}
  <div id="animated-picker" class="box mt-2 p-4">
    <p class="text-sm text-ink-2">
      An animated export shows one GIF or video and no other pictures. Pick it:
    </p>
    <div class="grid grid-cols-4 gap-2 pt-2">
      {#each pickable as item, index (item.key)}
        <button
          class="relative aspect-square cursor-pointer overflow-hidden rounded-ui border-2 border-control-border bg-canvas transition-colors duration-150 hover:border-accent active:border-accent-press"
          aria-label="{item.isGif ? 'GIF' : 'Video'} {index + 1}"
          onclick={() => pickAnimated(item)}
          type="button"
        >
          {#if item.src}
            <img class="size-full object-cover" alt="" src={item.src} />
          {/if}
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

{#if (editor.post && editor.alt) || canUpload}
  <!-- Ways to send it somewhere besides the file itself, kept small. -->
  <div class="mt-2 flex gap-2">
    {#if editor.post && editor.alt}
      <button
        class="btn btn-secondary btn-sm min-w-0 flex-1 whitespace-nowrap"
        disabled={!canDownload || editor.isDownloading || editor.isSharing || editor.isUploading}
        onclick={editor.getLink}
        type="button"
      >
        {#if editor.isSharing}
          <Spinner />
          Making link…
        {:else}
          <LinkSimple size={18} aria-hidden="true" />
          {account.isSignedIn ? "Get a link" : "Sign in to get a link"}
        {/if}
      </button>
    {/if}
    {#if canUpload}
      <button
        class="btn btn-secondary btn-sm min-w-0 flex-1 whitespace-nowrap"
        disabled={!canDownload || editor.isDownloading || editor.isSharing || editor.isUploading}
        onclick={editor.uploadToPhotoService}
        type="button"
      >
        {#if editor.isUploading}
          <Spinner />
          Uploading…
        {:else}
          <CloudArrowUp size={18} aria-hidden="true" />
          <span><span class="sr-only">Upload to </span>Photo service</span>
        {/if}
      </button>
    {/if}
  </div>
{/if}

{#if canUpload}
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
        onclick={copyPhoto}
        type="button"
      >
        {#if editor.photoCopied}
          <Check size={20} aria-hidden="true" />
          Copied
        {:else}
          <Copy size={20} aria-hidden="true" />
          Copy
        {/if}
      </button>
    </div>
  {/if}
{/if}

{#if canDownload && editor.alt}
  <AltText class="mt-2" text={editor.alt.text} />
{/if}

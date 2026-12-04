<script lang="ts">
  import CaretDown from "phosphor-svelte/lib/CaretDown";
  import Check from "phosphor-svelte/lib/Check";
  import DownloadSimple from "phosphor-svelte/lib/DownloadSimple";
  import Export from "phosphor-svelte/lib/Export";
  import FilmStrip from "phosphor-svelte/lib/FilmStrip";
  import LinkSimple from "phosphor-svelte/lib/LinkSimple";
  import GifFrames from "../icons/GifFrames.svelte";
  import { untrack } from "svelte";

  import { formatDate, type DateFormat } from "../../functions/util/format";
  import { account } from "../../lib/account.svelte";
  import { animatedKind, canSaveVideoAsGif } from "../../lib/animated";
  import { snippetFromSelection } from "../../lib/bodySnippet";
  import { savedStylePreset } from "../../lib/stylePresets";
  import { radioGroupKeys, radioTabIndex } from "../../lib/radioKeys";
  import { videoDuration } from "../../lib/videoDuration";
  import { editor, isTouchDevice } from "../../lib/editor.svelte";
  import {
    FRAME_SWATCHES,
    RATIO_PRESETS,
    isFrameSwatch,
    SOCIAL_PRESETS,
    presetById,
  } from "../../lib/frame";
  import { SORT_TYPES } from "../../types/reddit";
  import NumberField from "../ui/NumberField.svelte";
  import Range from "../ui/Range.svelte";
  import Segmented from "../ui/Segmented.svelte";
  import Select from "../ui/Select.svelte";
  import Spinner from "../ui/Spinner.svelte";
  import Switch from "../ui/Switch.svelte";
  import AltText from "./AltText.svelte";
  import CropDialog from "./CropDialog.svelte";
  import ExportPreview from "./ExportPreview.svelte";
  import ShareLinkDialog from "./ShareLinkDialog.svelte";
  import SettingsSection from "./SettingsSection.svelte";
  import StyleActions from "./StyleActions.svelte";
  import StylePicker from "./StylePicker.svelte";

  let {
    canDownload,
    hasBody,
    isAlbum,
    botCount,
    platform = "reddit",
    hasParent = false,
    hasLongText = false,
    hasCommunityNote = false,
    translateLabel = "",
    translateNote = "",
    replyStatus = "ready",
    media = [],
    hasBlurImage = false,
  }: {
    canDownload: boolean;
    hasBody: boolean;
    isAlbum: boolean;
    botCount: number;
    platform?: "reddit" | "x" | "hn" | "bsky" | "mastodon";
    hasParent?: boolean;
    hasLongText?: boolean;
    hasCommunityNote?: boolean;
    // Set when X can translate a post on the card.
    translateLabel?: string;
    translateNote?: string;
    replyStatus?: "loading" | "error" | "empty" | "ready";
    media?: {
      key: string;
      src: string;
      isVideo?: boolean;
      isGif?: boolean;
      video?: string;
      duration?: number;
    }[];
    hasBlurImage?: boolean;
  } = $props();

  const frameBackgrounds = [
    { value: "color", text: "Color" },
    { value: "blur", text: "Blurred picture" },
  ] as const;
  // Posts without a picture have nothing to blur, so they use the color.
  const isFrameBlur = $derived(editor.frameBackground === "blur" && hasBlurImage);
  const framePixels = $derived(presetById(editor.framePreset).pixels);
  const swatchIndex = $derived(
    FRAME_SWATCHES.findIndex((swatch) => swatch.value === editor.frameColor),
  );
  // The color picker only takes plain hex colors, so gradients show as white.
  const pickerColor = $derived(
    /^#[0-9a-f]{6}$/i.test(editor.frameColor) ? editor.frameColor : "#ffffff"
  );

  const shownCount = $derived(
    media.filter((item) => editor.isMediaShown(item.key)).length
  );
  const hasCrops = $derived(
    media.some((item) => editor.mediaCrops[item.key])
  );
  const hasFrames = $derived(
    media.some((item) => editor.mediaFrames[item.key])
  );
  const hasVideo = $derived(media.some((item) => item.isVideo));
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

  const pickAnimated = (item: (typeof media)[number]) => {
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

  const resetCrops = () => {
    for (const item of media) {
      editor.setCrop(item.key, null);
      editor.setFrame(item.key, null);
    }
  };

  // Bluesky and Mastodon posts use the X card and its options.
  const isX = $derived(platform === "x" || platform === "bsky" || platform === "mastodon");
  const isReddit = $derived(platform === "reddit");
  const LOGO_NAMES = {
    reddit: "Reddit logo",
    x: "X logo",
    hn: "Hacker News logo",
    bsky: "Bluesky logo",
    mastodon: "Mastodon logo",
  };

  const isTouch = isTouchDevice();

  const savedStyles = $derived(
    (account.styles ?? []).map((style) => savedStylePreset(style.id, style.name, style.settings))
  );

  // Where the defaults went is shown on the button for a moment after saving.
  let saveResult = $state<"account" | "browser" | "account-failed" | "failed" | null>(null);
  let saveTimer: ReturnType<typeof setTimeout> | undefined;
  const saveDefaults = async () => {
    saveResult = await editor.saveDefaults();
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => (saveResult = null), 2500);
  };

  const cardWidths = [
    { value: "auto", text: "Auto" },
    { value: "narrow", text: "Narrow" },
    { value: "medium", text: "Medium" },
    { value: "wide", text: "Wide" },
  ] as const;

  const themes = [
    { value: "light", text: "Light" },
    { value: "dark", text: "Dark" },
  ] as const;

  // Mastodon lists replies oldest first and calls likes favorites.
  const xReplySorts = $derived(
    platform === "mastodon"
      ? ([
          { value: "top", text: "Oldest" },
          { value: "likes", text: "Most favorited" },
          { value: "new", text: "Newest" },
        ] as const)
      : ([
          { value: "top", text: "Top" },
          { value: "likes", text: "Most liked" },
          { value: "new", text: "Newest" },
        ] as const)
  );

  const sortOptions = SORT_TYPES.map((value) => ({
    value,
    text: value.charAt(0).toUpperCase() + value.slice(1),
  }));
  // Hacker News has no comment scores, so only its own order and oldest first.
  const hnSortOptions = [
    { value: "best", text: "Best" },
    { value: "old", text: "Old" },
  ] as const;

  // Each format is shown as it would look, using today's date.
  const today = new Date();
  const dateFormats = (["short", "long", "us", "world", "iso"] as const).map(
    (value): { value: DateFormat; text: string } => ({
      value,
      text: formatDate(today, value),
    })
  );
  dateFormats.push({ value: "ago", text: "Time ago (9h)" });

  const timeDisplays = [
    { value: "today", text: "Today" },
    { value: "always", text: "Always" },
    { value: "off", text: "Off" },
  ] as const;

  const timeFormats = [
    { value: "12h", text: "12-hour" },
    { value: "24h", text: "24-hour" },
  ] as const;

  const inlineNames = [
    { value: "both", text: "Both" },
    { value: "name", text: "Name" },
    { value: "handle", text: "Handle" },
  ] as const;

  const redactStyles = [
    { value: "box", text: "Box" },
    { value: "scribble", text: "Scribble" },
    { value: "hide", text: "Hide" },
  ] as const;

  const bodyModes = [
    { value: "full", text: "Full" },
    { value: "snippet", text: "Snippet" },
    { value: "off", text: "Off" },
  ] as const;

  // Each closed section says what it's set to, so nothing needs opening to check.
  const postSummary = $derived(
    hasBody
      ? { full: "Full body", snippet: "Snippet", off: "No body" }[editor.postBody]
      : ""
  );
  const pictureSummary = $derived(
    media.length > 1
      ? `${shownCount} of ${media.length} shown`
      : hasCrops
        ? "Cropped"
        : ""
  );
  const pickedCount = $derived(editor.pickedIds?.size ?? 0);
  const replySummary = $derived(
    !editor.showXReplies
      ? "Off"
      : editor.pickedIds
        ? `${pickedCount} picked`
        : `${editor.xReplyCount} shown`
  );
  const commentSummary = $derived(
    !editor.showComments
      ? "Off"
      : editor.pickedIds
        ? `${pickedCount} picked`
        : `${editor.topLevelComments} shown`
  );
  const dateSummary = $derived(
    !editor.showDate
      ? editor.timeDisplay === "off" ? "Off" : "Time only"
      : (dateFormats.find((format) => format.value === editor.dateFormat)?.text ?? "")
  );
  const privacySummary = $derived(
    editor.isCensorUsernames || (isReddit && editor.isCensorSubreddits) ? "Redacted" : "Off"
  );
  const frameSummary = $derived(
    editor.frameEnabled ? presetById(editor.framePreset).text : "Off"
  );
  const appearanceSummary = $derived(
    [
      editor.theme === "dark" ? "Dark" : "Light",
      editor.cardWidth !== "auto" && editor.cardWidth,
    ]
      .filter(Boolean)
      .join(", ")
  );

  // A tap on the button can clear the highlight on touch screens, so the last
  // one is kept until it is used.
  $effect(() => {
    if (editor.postBody !== "snippet" || editor.bodySnippet) {
      return;
    }
    const onSelectionChange = () => {
      const snippet = snippetFromSelection(getSelection());
      if (snippet) {
        editor.bodySelection = snippet;
      }
    };
    document.addEventListener("selectionchange", onSelectionChange);
    return () =>
      document.removeEventListener("selectionchange", onSelectionChange);
  });

  const useSelection = () => {
    editor.bodySnippet = editor.bodySelection;
    editor.bodySelection = null;
    getSelection()?.removeAllRanges();
  };
</script>

<!-- On small screens this sits between the preview and the options. -->
<span class="sr-only" role="status">{renderStatus}</span>
<button
  class="btn btn-primary w-full"
  disabled={!canDownload || editor.isDownloading}
  onclick={editor.download}
  type="button"
>
  {#if editor.isDownloading && editor.animatedProgress === null}
    <Spinner />
    Rendering…
  {:else if isTouch}
    <Export size={20} weight="bold" aria-hidden="true" />
    Share image
  {:else}
    <DownloadSimple size={20} weight="bold" aria-hidden="true" />
    Download PNG
  {/if}
</button>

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
    <div class="box mt-2 p-3">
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
    disabled={!canDownload || editor.isDownloading || editor.isSharing}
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

{#if canDownload && editor.alt}
  <AltText class="mt-2" text={editor.alt.text} />
{/if}

<div class="mt-6 lg:mt-4">
  <StylePicker {savedStyles}>
    {#snippet actions()}
      <StyleActions />
    {/snippet}
  </StylePicker>
</div>

<div class="box mt-4 flex flex-col">
  <div class="divide-y divide-line">
    <!-- Only shown for posts these apply to. -->
    {#if hasBody || (isX && (hasParent || hasLongText || hasCommunityNote || translateLabel))}
      <SettingsSection title="Post" summary={postSummary}>
        {#if isX && hasParent}
          <Switch
            label="Show the posts it replies to"
            bind:checked={editor.showParentPost}
          />
        {/if}
        {#if isX && hasLongText}
          <Switch label="Full text of long posts" bind:checked={editor.showFullText} />
        {/if}
        {#if isX && translateLabel}
          <Switch label={translateLabel} bind:checked={editor.showTranslation} />
          {#if translateNote}
            <p class="pb-2 text-sm text-ink-2" role="status">{translateNote}</p>
          {/if}
        {/if}
        {#if isX && hasCommunityNote}
          <Switch label="Community Note" bind:checked={editor.showCommunityNote} />
        {/if}
        {#if hasBody}
          <Segmented
            label="Post body"
            options={bodyModes}
            bind:value={editor.postBody}
          />
          {#if editor.postBody === "snippet"}
            <div class="flex flex-col gap-3 pt-2 pb-2">
              {#if editor.bodySnippet}
                <button
                  class="btn btn-secondary btn-sm"
                  onclick={() => (editor.bodySnippet = null)}
                  type="button"
                >
                  Choose a different snippet
                </button>
              {:else}
                <p class="text-sm text-ink-2">
                  Highlight text in the post, then use it as the snippet.
                </p>
                <button
                  class="btn btn-secondary btn-sm"
                  disabled={!editor.bodySelection}
                  onclick={useSelection}
                  type="button"
                >
                  Use highlighted text
                </button>
              {/if}
            </div>
          {/if}
        {/if}
      </SettingsSection>
    {/if}

    {#if media.length}
      <SettingsSection title={media.length > 1 ? "Pictures" : "Picture"} summary={pictureSummary}>
        {#if media.length > 1}
          <p class="text-sm text-ink-2" aria-live="polite">
            {shownCount} of {media.length} shown. {isTouch ? "Tap" : "Click"} one to leave it out.
          </p>
          <div class="grid grid-cols-4 gap-2 py-2">
            {#each media as item, index (item.key)}
              {@const isShown = editor.isMediaShown(item.key)}
              <button
                class={[
                  "relative aspect-square cursor-pointer overflow-hidden rounded-ui border-2 bg-canvas transition-colors duration-150",
                  isShown ? "border-accent hover:border-accent-hover" : "border-line hover:border-ink-2",
                ]}
                aria-label="Picture {index + 1}"
                aria-pressed={isShown}
                onclick={() => editor.toggleMedia(item.key)}
                type="button"
              >
                <img
                  class={["size-full object-cover", !isShown && "opacity-40 grayscale"]}
                  alt=""
                  src={item.src}
                />
                {#if isShown}
                  <span
                    class="absolute top-1 right-1 flex size-5 items-center justify-center rounded-full bg-accent text-white"
                  >
                    <Check size={12} weight="bold" aria-hidden="true" />
                  </span>
                {/if}
              </button>
            {/each}
          </div>
        {/if}
        {#if isAlbum}
          <NumberField
            label="Album columns"
            max={50}
            min={1}
            bind:value={editor.imageColumns}
          />
        {/if}
        <div class="option-row">
          <span class="text-sm text-ink-2">
            {hasVideo
              ? `${isTouch ? "Tap" : "Click"} a picture in the preview to crop it, or a video to pick its frame.`
              : `${isTouch ? "Tap" : "Click"} a picture in the preview to crop it.`}
          </span>
          {#if hasCrops || hasFrames}
            <button
              class="link shrink-0 text-sm"
              onclick={resetCrops}
              type="button"
            >
              {hasFrames ? (hasCrops ? "Reset crops and frames" : "Reset frames") : "Reset crops"}
            </button>
          {/if}
        </div>
      </SettingsSection>
    {/if}

    {#snippet chooser(noun: string)}
      <div class="option-row">
        <span class="text-sm text-ink-2" aria-live="polite">
          {editor.isChoosing
            ? `Tick the ${noun} to keep in the preview.`
            : editor.pickedIds
              ? `${pickedCount} picked by hand.`
              : `Pick exactly which ${noun} to show.`}
        </span>
        <span class="flex shrink-0 items-center gap-3">
          {#if editor.pickedIds}
            <button class="link text-sm" onclick={editor.resetPicks} type="button">
              Use counts
            </button>
          {/if}
          {#if editor.isChoosing}
            <button
              class="btn btn-primary btn-sm"
              onclick={() => (editor.isChoosing = false)}
              type="button"
            >
              Done
            </button>
          {:else}
            <button class="btn btn-secondary btn-sm" onclick={editor.startChoosing} type="button">
              {editor.pickedIds ? "Edit" : "Choose"}
            </button>
          {/if}
        </span>
      </div>
    {/snippet}

    {#if isX}
      <SettingsSection title="Replies" summary={replySummary}>
        <Switch label="Show replies" bind:checked={editor.showXReplies} />
        {#if editor.showXReplies}
          <Select
            class="w-30 pointer-coarse:w-36"
            label="Sort"
            options={xReplySorts}
            bind:value={editor.xReplySort}
          />
          {#if !editor.pickedIds}
            <NumberField
              label="Replies"
              max={20}
              min={1}
              bind:value={editor.xReplyCount}
            />
          {/if}
          {#if replyStatus === "ready"}
            {@render chooser("replies")}
          {:else}
            <p class="text-sm text-ink-2" aria-live="polite">
              {replyStatus === "loading"
                ? "Loading replies…"
                : replyStatus === "error"
                  ? "Could not load the replies. Try again later."
                  : "This post has no replies yet."}
            </p>
          {/if}
        {/if}
      </SettingsSection>
    {/if}

    {#if !isX}
      <SettingsSection title="Comments" summary={commentSummary}>
        <Switch label="Show comments" bind:checked={editor.showComments} />
        {#if editor.showComments}
          {#if isReddit}
            <Select
              class="w-30 pointer-coarse:w-36"
              label="Sort"
              options={sortOptions}
              bind:value={editor.commentSort}
            />
          {:else}
            <Select
              class="w-30 pointer-coarse:w-36"
              label="Sort"
              options={hnSortOptions}
              bind:value={
                () => (editor.commentSort === "old" ? "old" : "best"),
                (value) => (editor.commentSort = value)
              }
            />
          {/if}
          {#if !editor.pickedIds}
            <NumberField
              label="Top-level comments"
              max={50}
              min={0}
              bind:value={editor.topLevelComments}
            />
            <NumberField
              label="Replies per comment"
              max={50}
              min={0}
              bind:value={editor.commentReplies}
            />
            <NumberField
              label="Reply depth"
              max={50}
              min={0}
              bind:value={editor.replyDepth}
            />
          {/if}
          {@render chooser("comments")}
          {#if isReddit}
            <Switch
              label={botCount ? `Hide bot comments (${botCount} found)` : "Hide bot comments (none found)"}
              bind:checked={editor.hideBots}
            />
          {/if}
        {/if}
      </SettingsSection>
    {/if}

    <SettingsSection title="Date and time" summary={dateSummary}>
      <Switch label="Show date" bind:checked={editor.showDate} />
      {#if editor.showDate}
        <Select
          class="w-36 pointer-coarse:w-44"
          label="Date format"
          options={dateFormats}
          bind:value={editor.dateFormat}
        />
      {/if}
      <!-- "Time ago" already says how recent it is. -->
      {#if !editor.showDate || editor.dateFormat !== "ago"}
        <Segmented
          label="Show time"
          options={timeDisplays}
          bind:value={editor.timeDisplay}
        />
        {#if editor.timeDisplay !== "off"}
          <Segmented
            label="Time format"
            options={timeFormats}
            bind:value={editor.timeFormat}
          />
        {/if}
      {/if}
    </SettingsSection>

    <SettingsSection title="Privacy" summary={privacySummary}>
      <Switch label="Redact usernames" bind:checked={editor.isCensorUsernames} />
      {#if isReddit}
        <Switch label="Redact subreddit" bind:checked={editor.isCensorSubreddits} />
      {/if}
      {#if (editor.isCensorUsernames || (isReddit && editor.isCensorSubreddits))}
        <Segmented
          label="Redact with"
          options={redactStyles}
          bind:value={editor.redactStyle}
        />
      {/if}
    </SettingsSection>

    <SettingsSection title="Frame" summary={frameSummary}>
      <Switch label="Add a frame" bind:checked={editor.frameEnabled} />
      {#if editor.frameEnabled}
        <label class="option-row">
          <span class="text-sm">Size</span>
          <span class="relative w-44 pointer-coarse:w-52">
            <select
              class="field option-control w-full appearance-none pr-6 pl-2 text-sm pointer-coarse:text-base"
              bind:value={editor.framePreset}
            >
              <optgroup label="Social media">
                {#each SOCIAL_PRESETS as preset (preset.id)}
                  <option value={preset.id}>{preset.text}</option>
                {/each}
              </optgroup>
              <optgroup label="Aspect ratio">
                {#each RATIO_PRESETS as preset (preset.id)}
                  <option value={preset.id}>{preset.text}</option>
                {/each}
              </optgroup>
            </select>
            <span
              class="pointer-events-none absolute inset-y-0 right-1.5 flex items-center"
            >
              <CaretDown size={14} weight="bold" aria-hidden="true" />
            </span>
          </span>
        </label>
        {#if framePixels}
          <p class="pb-1 text-right text-sm text-ink-2 tabular-nums">
            {framePixels[0]} × {framePixels[1]} px
          </p>
        {/if}
        {#if hasBlurImage}
          <Segmented
            label="Background"
            options={frameBackgrounds}
            bind:value={editor.frameBackground}
          />
        {/if}
        {#if isFrameBlur}
          <Range label="Blur" max={60} min={4} bind:value={editor.frameBlur} />
          <Range
            label="Darken"
            max={80}
            min={0}
            unit="%"
            bind:value={editor.frameDim}
          />
        {:else}
          <div
            class="flex flex-wrap gap-2 py-2"
            aria-label="Frame color"
            {@attach radioGroupKeys}
            role="radiogroup"
          >
            {#each FRAME_SWATCHES as swatch, index (swatch.value)}
              <button
                class={[
                  "size-7 cursor-pointer rounded-full border-2 pointer-coarse:size-9 transition-colors duration-150",
                  editor.frameColor === swatch.value ? "border-accent" : "border-line hover:border-ink-2",
                ]}
                style:background={swatch.value}
                aria-checked={editor.frameColor === swatch.value}
                aria-label={swatch.name}
                onclick={() => (editor.frameColor = swatch.value)}
                role="radio"
                tabindex={radioTabIndex(index, swatchIndex)}
                title={swatch.name}
                type="button"
              ></button>
            {/each}
            <label
              class={[
                "relative flex size-7 cursor-pointer items-center justify-center overflow-hidden rounded-full border-2 transition-colors duration-150 pointer-coarse:size-9 has-focus-visible:outline-2 has-focus-visible:outline-offset-2 has-focus-visible:outline-accent",
                isFrameSwatch(editor.frameColor)
                  ? "border-line hover:border-ink-2"
                  : "border-accent",
              ]}
              style:background="conic-gradient(#ff4f4f, #f4c542, #2f9e6e, #1d9bf0, #7c4dff, #ff4f81, #ff4f4f)"
              title="Custom color"
            >
              <span class="sr-only">Custom color</span>
              <input
                class="absolute inset-0 size-full cursor-pointer opacity-0"
                oninput={(event) => (editor.frameColor = event.currentTarget.value)}
                type="color"
                value={pickerColor}
              />
            </label>
          </div>
        {/if}
        <Range label="Padding" max={160} min={0} step={4} bind:value={editor.framePadding} />
        <Range label="Corners" max={40} min={0} bind:value={editor.frameRadius} />
        <Switch label="Shadow" bind:checked={editor.frameShadow} />
      {/if}
    </SettingsSection>

    <SettingsSection title="Appearance" summary={appearanceSummary}>
      <Segmented label="Theme" options={themes} bind:value={editor.theme} />
      <Segmented label="Width" options={cardWidths} bind:value={editor.cardWidth} />
      <Switch label="Hide watermark" bind:checked={editor.hideWatermark} />
      <Switch label={LOGO_NAMES[platform]} bind:checked={editor.showLogo} />
      {#if isX}
        <Switch label="Profile pictures" bind:checked={editor.showXProfileIcons} />
        <Segmented
          label="Reply and quote names"
          options={inlineNames}
          bind:value={editor.xInlineNames}
        />
      {:else if isReddit}
        <Switch label="Subreddit icon" bind:checked={editor.showSubredditIcon} />
        <Switch label="Profile pictures" bind:checked={editor.showProfileIcons} />
        <Switch label="Hide post tags" bind:checked={editor.hidePostTags} />
        <Switch label="Hide user flair" bind:checked={editor.hideUserFlair} />
      {/if}
    </SettingsSection>
  </div>

  <div class="border-t border-line p-4 py-3">
    <button
      class="btn btn-secondary btn-sm h-auto min-h-9 w-full py-1.5 text-center pointer-coarse:h-auto pointer-coarse:min-h-11"
      onclick={saveDefaults}
      type="button"
    >
      <span aria-live="polite">
        {#if saveResult === "account"}
          Saved to your account
        {:else if saveResult === "browser"}
          Saved to this browser's local storage
        {:else if saveResult === "account-failed"}
          Saved to this browser only. Your account couldn't be updated, so try again later.
        {:else if saveResult === "failed"}
          Could not save: local storage is blocked
        {:else}
          Save as default
        {/if}
      </span>
    </button>
  </div>
</div>

<ExportPreview />
<ShareLinkDialog />
{#if editor.cropping}
  {#key editor.cropping}
    <CropDialog target={editor.cropping} />
  {/key}
{/if}

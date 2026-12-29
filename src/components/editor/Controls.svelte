<script lang="ts">
  import Check from "phosphor-svelte/lib/Check";

  import { account } from "../../lib/account.svelte";
  import { snippetFromSelection } from "../../lib/bodySnippet";
  import { editor } from "../../lib/editor.svelte";
  import { isTouchDevice } from "../../lib/exportFile";
  import { formatDate, type DateFormat } from "../../lib/format";
  import { PLATFORM_NAMES, type Platform } from "../../lib/platforms";
  import { savedStylePreset } from "../../lib/stylePresets";
  import { SORT_TYPES } from "../../types/reddit";
  import NumberField from "../ui/NumberField.svelte";
  import Segmented from "../ui/Segmented.svelte";
  import Select from "../ui/Select.svelte";
  import Switch from "../ui/Switch.svelte";
  import CropDialog from "./CropDialog.svelte";
  import ExportActions from "./ExportActions.svelte";
  import ExportPreview from "./ExportPreview.svelte";
  import FrameSection from "./FrameSection.svelte";
  import type { EditorMedia } from "./media";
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
    hasQuoted = false,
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
    platform?: Platform;
    hasParent?: boolean;
    hasLongText?: boolean;
    hasCommunityNote?: boolean;
    hasQuoted?: boolean;
    // Set when X can translate a post on the card.
    translateLabel?: string;
    translateNote?: string;
    replyStatus?: "loading" | "error" | "empty" | "ready";
    media?: EditorMedia[];
    hasBlurImage?: boolean;
  } = $props();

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
  const resetCrops = () => {
    for (const item of media) {
      editor.setCrop(item.key, null);
      editor.setFrame(item.key, null);
    }
  };

  // Bluesky and Mastodon posts use the X card and its options.
  const usesXCard = $derived(platform === "x" || platform === "bsky" || platform === "mastodon");
  const isReddit = $derived(platform === "reddit");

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
  const appearanceSummary = $derived(editor.theme === "dark" ? "Dark" : "Light");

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

<ExportActions {canDownload} {media} />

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
    {#if hasBody || (usesXCard && (hasParent || hasLongText || hasCommunityNote || hasQuoted || translateLabel))}
      <SettingsSection title="Post" summary={postSummary}>
        {#if usesXCard && hasParent}
          <Switch
            label="Show the posts it replies to"
            bind:checked={editor.showParentPost}
          />
        {/if}
        {#if usesXCard && hasLongText}
          <Switch label="Full text of long posts" bind:checked={editor.showFullText} />
        {/if}
        {#if usesXCard && translateLabel}
          <Switch label={translateLabel} bind:checked={editor.showTranslation} />
          {#if editor.showTranslation}
            <Switch label="Show “Translated from”" bind:checked={editor.showTranslatedNote} />
          {/if}
          {#if translateNote}
            <p class="pb-2 text-sm text-ink-2" role="status">{translateNote}</p>
          {/if}
        {/if}
        {#if usesXCard && hasQuoted}
          <Switch label="Quoted post" bind:checked={editor.showQuotedPost} />
        {/if}
        {#if usesXCard && hasCommunityNote}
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
          <p id="picture-count" class="text-sm text-ink-2" aria-live="polite">
            {shownCount} of {media.length} shown. {isTouch ? "Tap" : "Click"} one to leave it out.
            {#if !editor.canShowMore && editor.isOverCap}
              Only {editor.mediaCap} fit in one image. Turn on One image per picture to use them all.
            {/if}
          </p>
          {#if editor.splitPhotos && editor.shownPostMedia.length < editor.postMedia.length}
            <button class="btn-text self-start text-sm" onclick={editor.showAllMedia} type="button">
              Show all {editor.postMedia.length}
            </button>
          {/if}
          <div class="grid grid-cols-4 gap-2 py-2">
            {#each media as item, index (item.key)}
              {@const isShown = editor.isMediaShown(item.key)}
              {@const isFull = !isShown && !editor.canShowMore && editor.postMedia.includes(item.key)}
              <button
                class={[
                  "relative aspect-square overflow-hidden rounded-ui border-2 bg-canvas transition-colors duration-150",
                  isFull ? "cursor-not-allowed" : "cursor-pointer",
                  isShown ? "border-accent hover:border-accent-hover" : "border-line",
                  !isShown && !isFull && "hover:border-ink-2",
                  isFull && "opacity-50",
                ]}
                aria-label="Picture {index + 1}"
                aria-describedby={isFull ? "picture-count" : undefined}
                aria-disabled={isFull || undefined}
                aria-pressed={isShown}
                onclick={() => editor.toggleMedia(item.key)}
                type="button"
              >
                {#if item.src}
                  <img
                    class={["size-full object-cover", !isShown && "opacity-40 grayscale"]}
                    alt=""
                    src={item.src}
                  />
                {/if}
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

    {#if usesXCard}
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

    {#if !usesXCard}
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

    <FrameSection {hasBlurImage} />

    <SettingsSection title="Appearance" summary={appearanceSummary}>
      <Segmented label="Theme" options={themes} bind:value={editor.theme} />
      <Switch label="Hide watermark" bind:checked={editor.hideWatermark} />
      <Switch label={`${PLATFORM_NAMES[platform]} logo`} bind:checked={editor.showLogo} />
      {#if usesXCard}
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

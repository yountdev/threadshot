<script lang="ts">
  import { tick } from "svelte";
  import ArrowSquareOut from "../../icons/ArrowSquareOut.svelte";
  import Play from "../../icons/Play.svelte";

  import { censorSafeHtml } from "../../../lib/censorText";
  import { editor } from "../../../lib/editor.svelte";
  import { trackPendingImage } from "../../../lib/imagesLoaded";
  import { sanitizeHtml, type SanitizedHtml } from "../../../lib/sanitizeHtml";
  import { redditImageUrl } from "../../../lib/redditParse";
  import type { RedditSubmission } from "../../../types/reddit";
  import CroppedImage from "./CroppedImage.svelte";
  import MediaTag from "./MediaTag.svelte";
  import { albumItems, gifVideo } from "./album";
  import { proxiedImageSrc } from "./proxy";
  import { isBlack, isVideoUrl, videoFrame } from "./videoFrame";

  let { submission }: { submission: RedditSubmission } = $props();

  // Anything but "full" leaves the whole body showing until a snippet is chosen.
  const bodyHtml: SanitizedHtml = $derived.by(() => {
    if (editor.postBody === "off") {
      return sanitizeHtml("");
    }
    const html =
      (editor.postBody === "snippet" && editor.bodySnippet) ||
      submission.selftext_html;
    return html
      ? censorSafeHtml(sanitizeHtml(html), {
          subreddits: editor.isCensorSubreddits,
          usernames: editor.isCensorUsernames,
          style: editor.redactStyle,
        })
      : sanitizeHtml("");
  });
  const imageUrl = $derived(redditImageUrl(submission));
  // A lone picture takes the shape it was cropped to.
  const imageCrop = $derived(
    imageUrl ? editor.mediaCrops[imageUrl] : undefined
  );

  // A GIF posted as a picture plays in an animated export from its MP4 copy.
  const imageVideo = $derived(gifVideo(submission));
  const imageFrame = $derived(
    imageUrl ? editor.mediaFrames[imageUrl]?.src : undefined
  );

  const openImageCrop = () => {
    const src = imageUrl && proxiedImageSrc(imageUrl);
    if (imageUrl && src) {
      editor.openCrop(imageUrl, src, imageVideo);
    }
  };

  // Split by picture, the album shows one picture at a time.
  const shownAlbum = $derived(albumItems(submission).filter((item) => editor.isMediaShown(item.url)));
  const visibleAlbum = $derived(
    editor.isSplittingPhotos ? shownAlbum.slice(editor.photoOffset, editor.photoOffset + 1) : shownAlbum
  );

  const previewUrl = $derived(submission.preview?.images?.[0]?.source?.url);
  let videoThumbnail = $state<string | null>(null);
  let videoFrameState = $state<"idle" | "loading" | "done">("idle");

  const redditVideo = $derived(submission.media?.reddit_video);
  const videoUrl = $derived(redditVideo?.fallback_url);
  const videoDash = $derived(redditVideo?.dash_url);
  const videoHasAudio = $derived(redditVideo?.has_audio);

  const isGif = $derived(Boolean(redditVideo?.is_gif));
  // The video is keyed by its own URL, like a picture, for its crop and frame.
  const videoKey = $derived(isVideoUrl(videoUrl) ? videoUrl : undefined);
  const savedThumbnail = $derived(videoKey ? editor.mediaThumbnails[videoKey] : undefined);
  const videoSrc = $derived(
    videoThumbnail || savedThumbnail || (previewUrl && proxiedImageSrc(previewUrl)) || ""
  );
  const videoCrop = $derived(videoKey ? editor.mediaCrops[videoKey] : undefined);
  const pickedFrame = $derived(videoKey ? editor.mediaFrames[videoKey]?.src : undefined);
  const isPendingVideoFrame = $derived(
    submission.linkType === "video" &&
      Boolean(videoKey) &&
      (videoFrameState === "loading" ||
        (!previewUrl && !videoThumbnail && !savedThumbnail && videoFrameState === "idle"))
  );

  const openVideoCrop = () => {
    if (videoKey && videoSrc) {
      editor.openCrop(videoKey, videoSrc, videoKey);
    }
  };

  let lastVideoUrl: string | undefined;
  $effect(() => {
    if (videoUrl !== lastVideoUrl) {
      lastVideoUrl = videoUrl;
      videoThumbnail = null;
      videoFrameState = "idle";
    }
  });

  const loadVideoFrame = async (target?: Node | null) => {
    const pending = extractFrame();
    trackPendingImage(pending, target);
    await pending;
  };

  const extractFrame = async () => {
    const targetUrl = videoUrl;
    if (!isVideoUrl(targetUrl) || videoFrameState === "loading") {
      return;
    }
    videoFrameState = "loading";
    try {
      const frame = await videoFrame(targetUrl);
      if (videoUrl === targetUrl && frame) {
        videoThumbnail = frame;
        editor.setThumbnail(targetUrl, frame);
        await tick();
      }
    } finally {
      if (videoUrl === targetUrl) {
        videoFrameState = "done";
      }
    }
  };

  $effect(() => {
    if (
      submission.linkType === "video" &&
      !previewUrl &&
      !videoThumbnail &&
      !savedThumbnail &&
      videoFrameState === "idle"
    ) {
      loadVideoFrame();
    }
  });

  const host = $derived.by(() => {
    try {
      return submission.url ? new URL(submission.url).host : "";
    } catch {
      return "";
    }
  });
  // A crosspost's url is usually the parent permalink, not a picture. There is
  // no separate layout for it, so it uses the same preview card as a link.
  const isLinkCard = $derived(
    submission.linkType === "external" || submission.linkType === "crosspost"
  );
</script>

{#snippet picture(src: string, alt: string)}
  {@const image = proxiedImageSrc(src)}
  {#if image}
    <img class="max-h-[520px] w-full bg-ap-line object-contain" {alt} src={image} />
  {/if}
{/snippet}

{#snippet thumbnail(src: string, alt = "Video thumbnail")}
  <img
    class="max-h-[520px] w-full bg-ap-line object-contain"
    {alt}
    data-video={videoKey}
    data-video-dash={videoKey ? videoDash : undefined}
    data-video-fit="contain"
    data-video-gif={videoKey && isGif ? "true" : undefined}
    data-video-has-audio={videoKey && videoHasAudio !== undefined ? String(videoHasAudio) : undefined}
    onload={(event) => {
      const img = event.currentTarget as HTMLImageElement;
      if (!videoThumbnail && !savedThumbnail && !pickedFrame && isBlack(img)) {
        loadVideoFrame(img);
      }
    }}
    {src}
  />
{/snippet}

{#if submission.linkType === "image" && imageUrl}
  {@const image = proxiedImageSrc(imageUrl)}
  {#if image}
    <div class="relative overflow-hidden rounded-[10px]" data-split-first>
      {#if imageCrop}
        <div style:aspect-ratio={imageCrop.aspect}>
          <CroppedImage
            class="size-full bg-ap-line"
            alt="Post image"
            mediaKey={imageUrl}
            src={image}
            video={imageVideo}
          />
        </div>
      {:else}
        <div
          class="cursor-pointer"
          aria-label={imageVideo ? "Crop or pick a frame: Post GIF" : "Crop this picture: Post image"}
          onclick={openImageCrop}
          onkeydown={(event) => {
            if (event.key === "Enter" || event.key === " ") {
              event.preventDefault();
              openImageCrop();
            }
          }}
          role="button"
          tabindex="0"
          title={imageVideo ? "Crop or pick a frame" : "Crop this picture"}
        >
          {#if imageVideo}
            <img
              class="max-h-[520px] w-full bg-ap-line object-contain"
              alt=""
              data-video={imageVideo}
              data-video-fit="contain"
              src={imageFrame ?? image}
            />
          {:else}
            {@render picture(imageUrl, "")}
          {/if}
        </div>
      {/if}
      {#if imageVideo}
        <MediaTag label="GIF" />
      {/if}
    </div>
  {/if}
{:else if submission.linkType === "album" && visibleAlbum.length}
  <div
    class="relative grid gap-1 overflow-hidden rounded-[10px]"
    data-split-first
    style:grid-template-columns="repeat({visibleAlbum.length === 1 ? 1 : editor.imageColumns}, 1fr)"
  >
    {#each visibleAlbum as item (item.id)}
      {@const image = proxiedImageSrc(item.url)}
      {#if image}
        <!-- A picture on its own keeps its shape, or the shape it was cropped to. -->
        <div
          class={["relative", visibleAlbum.length > 1 && "aspect-square"]}
          style:aspect-ratio={visibleAlbum.length === 1 ? editor.mediaCrops[item.url]?.aspect : undefined}
        >
          <CroppedImage
            class="size-full bg-ap-line"
            alt="Album item"
            mediaKey={item.url}
            src={image}
            video={item.video}
          />
          {#if item.video}
            <MediaTag label="GIF" />
          {/if}
        </div>
      {/if}
    {/each}
    {#if editor.isSplittingPhotos}
      <span class="photo-marker">{editor.photoNumber}/{editor.photoParts}</span>
    {/if}
  </div>
{:else if submission.linkType === "video" && (videoSrc || isPendingVideoFrame)}
  <div
    class="relative overflow-hidden rounded-[10px]"
    data-split-first
    data-video-frame-pending={isPendingVideoFrame ? "true" : undefined}
  >
    {#if videoSrc}
      {#if videoKey && videoCrop}
        <div style:aspect-ratio={videoCrop.aspect}>
          <CroppedImage
            class="size-full bg-ap-line"
            alt="Video thumbnail"
            mediaKey={videoKey}
            src={videoSrc}
            video={videoKey}
            {videoDash}
            {videoHasAudio}
            videoIsGif={isGif}
          />
        </div>
      {:else if videoKey}
        <div
          class="cursor-pointer"
          aria-label="Crop or pick a frame: Video thumbnail"
          onclick={openVideoCrop}
          onkeydown={(event) => {
            if (event.key === "Enter" || event.key === " ") {
              event.preventDefault();
              openVideoCrop();
            }
          }}
          role="button"
          tabindex="0"
          title="Crop or pick a frame"
        >
          {@render thumbnail(pickedFrame ?? videoSrc, "")}
        </div>
      {:else}
        {@render thumbnail(videoSrc)}
      {/if}
      {#if !pickedFrame}
        <span
          class="pointer-events-none absolute inset-0 flex items-center justify-center bg-black/10"
        >
          <span
            class="flex size-14 items-center justify-center rounded-full bg-black/60 text-white"
            data-keep-size
          >
            <Play size={26} aria-hidden="true" />
          </span>
        </span>
      {/if}
      {#if isGif}
        <MediaTag label="GIF" />
      {:else if pickedFrame}
        <MediaTag label="Video" />
      {/if}
    {/if}
  </div>
{:else if isLinkCard && previewUrl}
  <div class="relative overflow-hidden rounded-[10px]" data-split-first>
    {@render picture(previewUrl, "Link preview")}
    <span
      class="absolute inset-x-0 bottom-0 flex items-center gap-1.5 bg-black/60 px-3 py-1.5 text-xs font-semibold text-white"
    >
      {host}
      <ArrowSquareOut size={14} aria-hidden="true" />
    </span>
  </div>
{:else if isLinkCard && host}
  <p class="text-sm font-semibold text-ap-link" data-split-first>{host}</p>
{/if}

{#if bodyHtml}
  <div
    dir="auto"
    class={["md text-base leading-[22px]", submission.linkType !== "self" && "mt-3"]}
    data-post-body
  >
    <!-- eslint-disable-next-line svelte/no-at-html-tags -- cleaned by sanitizeHtml -->
    {@html bodyHtml}
  </div>
{/if}

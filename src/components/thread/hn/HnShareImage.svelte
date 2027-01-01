<script lang="ts">
  import ArrowUp from "../../icons/ArrowUp.svelte";
  import ChatCircle from "../../icons/ChatCircle.svelte";
  import Clock from "../../icons/Clock.svelte";

  import { censorSafeHtml } from "../../../lib/censorText";
  import { escapeHtml } from "../../../lib/escapeHtml";
  import { formatCount } from "../../../lib/format";
  import { editor } from "../../../lib/editor.svelte";
  import { CARD_WIDTH } from "../../../lib/frame";
  import { hnSite, shownHnComments } from "../../../lib/hnData";
  import { pickEntries, type PickNode } from "../../../lib/pickComments";
  import { sanitizeHtml, type SanitizedHtml } from "../../../lib/sanitizeHtml";
  import { wrapLeadText } from "../../../lib/splitPost";
  import type { HnComment as HnCommentData, HnThread } from "../../../types/hn";
  import MoreMarker from "../pick/MoreMarker.svelte";
  import Poll from "../Poll.svelte";
  import SiteLogo from "../SiteLogo.svelte";
  import Username from "../Username.svelte";
  import Watermark from "../Watermark.svelte";
  import HnComment from "./HnComment.svelte";

  let {
    id,
    thread,
    pickTree = [],
  }: { id?: string; thread: HnThread; pickTree?: PickNode<HnCommentData>[] } = $props();

  const story = $derived(thread.story);
  const site = $derived(hnSite(story.url));
  const timestamp = $derived(editor.timestamp(story.time));
  const shownComments = $derived(shownHnComments(thread, editor));
  const picks = $derived(
    editor.pickedIds && editor.showComments
      ? pickEntries(pickTree, editor.pickedIds, editor.isChoosing)
      : null
  );
  const isPostLast = $derived((picks ?? shownComments).length === 0);

  const titleHtml = $derived(
    editor.isCensorUsernames
      ? censorSafeHtml(sanitizeHtml(escapeHtml(story.title)), {
          usernames: true,
          subreddits: false,
          handles: true,
          style: editor.redactStyle,
        })
      : ""
  );
  const isAuthorHidden = $derived(
    editor.isCensorUsernames && editor.redactStyle === "hide"
  );

  // Anything but "full" leaves the whole body showing until a snippet is chosen.
  const bodyHtml: SanitizedHtml = $derived.by(() => {
    if (editor.postBody === "off") {
      return sanitizeHtml("");
    }
    const html = wrapLeadText((editor.postBody === "snippet" && editor.bodySnippet) || story.html || "");
    return html
      ? censorSafeHtml(sanitizeHtml(html), {
          subreddits: false,
          usernames: editor.isCensorUsernames,
          handles: editor.isCensorUsernames,
          style: editor.redactStyle,
        })
      : sanitizeHtml("");
  });
</script>

<!-- A share card, like a Reddit thread, laid out like a story on HN. -->
<div
  {id}
  class="ap relative bg-ap-bg font-export text-start text-ap-text"
  style:width="{CARD_WIDTH}px"
  data-theme={editor.theme}
>
  {#if editor.showLogo}
    <SiteLogo site="hn" class="absolute top-5 right-4" />
  {/if}

  <article class={["border-ap-line px-4 pt-5 pb-4", isPostLast ? "" : "border-b"]}>
    <h2
      dir="auto"
      class={["text-[22px] leading-[1.2] font-bold wrap-anywhere", editor.showLogo && "pr-9"]}
    >
      {#if titleHtml}
        <!-- eslint-disable-next-line svelte/no-at-html-tags -- escaped and redacted -->
        {@html titleHtml}
      {:else}
        {story.title}
      {/if}
    </h2>

    <div class="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 text-[13px]">
      {#if site}
        <span class="font-semibold text-ap-link">{site}</span>
      {/if}
      {#if story.by && !isAuthorHidden}
        <span class="text-ap-muted">by <Username name={story.by} prefix="" /></span>
      {/if}
    </div>

    {#if bodyHtml}
      <div dir="auto" class="md mt-3 text-base leading-[22px]" data-post-body>
        <!-- eslint-disable-next-line svelte/no-at-html-tags -- cleaned by fetchHnThread and snippetFromSelection -->
        {@html bodyHtml}
      </div>
    {/if}

    {#if story.poll}
      <div class="mt-3"><Poll poll={story.poll} variant="hn" /></div>
    {/if}

    <footer
      class="mt-3 flex flex-wrap items-center gap-x-4 gap-y-1 text-[13px] font-medium text-ap-muted"
    >
      {#if story.type !== "job"}
        <span class="inline-flex items-center gap-1">
          <span class="text-ap-up"><ArrowUp size={15} aria-hidden="true" /></span>
          {formatCount(story.score)}
        </span>
        <span class="inline-flex items-center gap-1">
          <ChatCircle size={15} aria-hidden="true" />
          {formatCount(story.comments)}
        </span>
      {/if}
      {#if timestamp}
        <span class="inline-flex items-center gap-1 whitespace-nowrap">
          <Clock size={15} aria-hidden="true" />
          {timestamp}
        </span>
      {/if}
      {#if isPostLast && !editor.hideWatermark}
        <Watermark class="grow text-right" />
      {/if}
    </footer>
  </article>

  {#if picks}
    {#each picks as entry (entry.id)}
      {#if entry.kind === "gap"}
        <MoreMarker count={entry.count} />
      {:else}
        <HnComment
          comment={entry.item}
          postUtc={story.time}
          op={story.by}
          picks={entry.replies}
          isKept={entry.isKept}
        />
      {/if}
    {/each}
  {:else}
    {#each shownComments as comment (comment.id)}
      <HnComment {comment} postUtc={story.time} op={story.by} />
    {/each}
  {/if}

  {#if !editor.hideWatermark && !isPostLast}
    <Watermark class="px-4 py-3 text-right" />
  {/if}
</div>

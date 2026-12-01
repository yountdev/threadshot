<script lang="ts">
  import ArrowUp from "phosphor-svelte/lib/ArrowUp";
  import ChatCircle from "phosphor-svelte/lib/ChatCircle";
  import Clock from "phosphor-svelte/lib/Clock";

  import { applyCensoring } from "../../../functions/util/censorText";
  import { formatCount } from "../../../functions/util/format";
  import { editor } from "../../../lib/editor.svelte";
  import { hnSite, sortedHnComments } from "../../../lib/hnData";
  import type { HnThread } from "../../../types/hn";
  import SiteLogo from "../SiteLogo.svelte";
  import Username from "../Username.svelte";
  import Watermark from "../Watermark.svelte";
  import HnComment from "./HnComment.svelte";

  let { id, thread }: { id?: string; thread: HnThread } = $props();

  const story = $derived(thread.story);
  const site = $derived(hnSite(story.url));
  const timestamp = $derived(editor.timestamp(story.time));
  // A link to one comment shows that comment whatever the count is set to.
  const shownComments = $derived(
    editor.showComments
      ? sortedHnComments(thread.comments, editor.commentSort === "old").slice(
          0,
          thread.focus ? 1 : editor.topLevelComments
        )
      : []
  );
  const isPostLast = $derived(shownComments.length === 0);

  // Anything but "full" leaves the whole body showing until a snippet is chosen.
  const bodyHtml = $derived.by(() => {
    if (editor.postBody === "off") {
      return "";
    }
    const html = (editor.postBody === "snippet" && editor.bodySnippet) || story.html;
    return html
      ? applyCensoring(html, {
          subreddits: false,
          usernames: editor.isCensorUsernames,
          style: editor.redactStyle,
        })
      : "";
  });
</script>

<!-- A 390px share card, like a Reddit thread, laid out like a story on HN. -->
<div
  {id}
  class="ap relative w-[390px] bg-ap-bg font-export text-left text-ap-text"
  data-theme={editor.theme}
>
  {#if editor.showLogo}
    <SiteLogo site="hn" class="absolute top-5 right-4" />
  {/if}

  <article class={["border-ap-line px-4 pt-5 pb-4", isPostLast ? "" : "border-b"]}>
    <h1 class={["text-[22px] leading-[1.2] font-bold", editor.showLogo && "pr-9"]}>
      {story.title}
    </h1>

    <div class="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 text-[13px]">
      {#if site}
        <span class="font-semibold text-ap-link">{site}</span>
      {/if}
      {#if story.by}
        <span class="text-ap-muted">by <Username name={story.by} prefix="" /></span>
      {/if}
    </div>

    {#if bodyHtml}
      <div class="md mt-3 text-base leading-[22px]" data-post-body>
        <!-- eslint-disable-next-line svelte/no-at-html-tags -- cleaned by fetchHnThread and snippetFromSelection -->
        {@html bodyHtml}
      </div>
    {/if}

    <footer
      class="mt-3 flex flex-wrap items-center gap-x-4 gap-y-1 text-[13px] font-medium text-ap-muted"
    >
      {#if story.type !== "job"}
        <span class="inline-flex items-center gap-1">
          <span class="text-ap-up"><ArrowUp size={15} weight="bold" /></span>
          {formatCount(story.score)}
        </span>
        <span class="inline-flex items-center gap-1">
          <ChatCircle size={15} weight="bold" />
          {formatCount(story.comments)}
        </span>
      {/if}
      {#if timestamp}
        <span class="inline-flex items-center gap-1 whitespace-nowrap">
          <Clock size={15} weight="bold" />
          {timestamp}
        </span>
      {/if}
      {#if isPostLast && !editor.hideWatermark}
        <Watermark class="grow text-right" />
      {/if}
    </footer>
  </article>

  {#each shownComments as comment (comment.id)}
    <HnComment {comment} postUtc={story.time} op={story.by} />
  {/each}

  {#if !editor.hideWatermark && !isPostLast}
    <Watermark class="px-4 py-3 text-right" />
  {/if}
</div>

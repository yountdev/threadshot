<script lang="ts">
  import { censorSafeHtml } from "../../../lib/censorText";
  import { editor } from "../../../lib/editor.svelte";
  import type { PickEntry } from "../../../lib/pickComments";
  import { sanitizeHtml, type SanitizedHtml } from "../../../lib/sanitizeHtml";
  import type { HnComment } from "../../../types/hn";
  import MoreMarker from "../pick/MoreMarker.svelte";
  import PickToggle from "../pick/PickToggle.svelte";
  import Username from "../Username.svelte";
  import HnCommentView from "./HnComment.svelte";

  // `level` is the depth within the image, 0 for a top-level comment.
  let {
    comment,
    postUtc,
    op,
    level = 0,
    picks,
    isKept = true,
  }: {
    comment: HnComment;
    postUtc: number;
    op?: string;
    level?: number;
    picks?: PickEntry<HnComment>[];
    isKept?: boolean;
  } = $props();

  const timestamp = $derived(editor.commentTimestamp(comment.time, postUtc));
  const replies = $derived(
    level < editor.replyDepth ? comment.replies.slice(0, editor.commentReplies) : []
  );
  const body: SanitizedHtml = $derived(
    censorSafeHtml(sanitizeHtml(comment.html), {
      subreddits: false,
      usernames: editor.isCensorUsernames,
      handles: editor.isCensorUsernames,
      style: editor.redactStyle,
    })
  );
</script>

<div
  class={level === 0 ? "border-b border-ap-line px-4 py-3" : "mt-3 border-s-[3px] ps-3"}
  style:border-inline-start-color={level > 0 ? `var(--ap-t${((level - 1) % 6) + 1})` : undefined}
>
  <div class={["flex items-center justify-between gap-3 text-[13px] leading-5", !isKept && "opacity-40"]}>
    <span class="flex min-w-0 flex-wrap items-center gap-x-2 font-semibold text-ap-muted">
      {#if editor.isChoosing}
        <PickToggle
          id={String(comment.id)}
          {isKept}
          label={comment.by ? `Keep the comment by ${comment.by}` : "Keep the deleted comment"}
        />
      {/if}
      {#if comment.by}
        <Username name={comment.by} prefix="" />
        {#if comment.by === op}
          <span class="rounded-[3px] bg-ap-line px-1 text-[11px] leading-4 text-ap-text">OP</span>
        {/if}
      {:else}
        <span class="italic">[deleted]</span>
      {/if}
    </span>
    {#if timestamp}
      <span class="shrink-0 whitespace-nowrap text-ap-muted">{timestamp}</span>
    {/if}
  </div>

  {#if body}
    <div dir="auto" class={["md mt-1 text-base leading-[22px]", !isKept && "opacity-40"]}>
      <!-- eslint-disable-next-line svelte/no-at-html-tags -- cleaned by fetchHnThread -->
      {@html body}
    </div>
  {/if}

  {#if picks}
    {#each picks as entry (entry.id)}
      {#if entry.kind === "gap"}
        <MoreMarker count={entry.count} level={level + 1} />
      {:else}
        <HnCommentView
          comment={entry.item}
          {postUtc}
          {op}
          level={level + 1}
          picks={entry.replies}
          isKept={entry.isKept}
        />
      {/if}
    {/each}
  {:else}
    {#each replies as reply (reply.id)}
      <HnCommentView comment={reply} {postUtc} {op} level={level + 1} />
    {/each}
  {/if}
</div>

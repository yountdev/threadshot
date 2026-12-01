<script lang="ts">
  import { applyCensoring } from "../../../functions/util/censorText";
  import { editor } from "../../../lib/editor.svelte";
  import type { HnComment } from "../../../types/hn";
  import Username from "../Username.svelte";
  import HnCommentView from "./HnComment.svelte";

  // `level` is the depth within the image, 0 for a top-level comment.
  let {
    comment,
    postUtc,
    op,
    level = 0,
  }: {
    comment: HnComment;
    postUtc: number;
    op?: string;
    level?: number;
  } = $props();

  const timestamp = $derived(editor.commentTimestamp(comment.time, postUtc));
  const replies = $derived(
    level < editor.replyDepth ? comment.replies.slice(0, editor.commentReplies) : []
  );
  const body = $derived(
    applyCensoring(comment.html, {
      subreddits: false,
      usernames: editor.isCensorUsernames,
      style: editor.redactStyle,
    })
  );
</script>

<div
  class={level === 0 ? "border-b border-ap-line px-4 py-3" : "mt-3 border-l-[3px] pl-3"}
  style:border-left-color={level > 0 ? `var(--ap-t${((level - 1) % 6) + 1})` : undefined}
>
  <div class="flex items-center justify-between gap-3 text-[13px] leading-5">
    <span class="flex min-w-0 flex-wrap items-center gap-x-2 font-semibold text-ap-muted">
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
    <div class="md mt-1 text-base leading-[22px]">
      <!-- eslint-disable-next-line svelte/no-at-html-tags -- cleaned by fetchHnThread -->
      {@html body}
    </div>
  {/if}

  {#each replies as reply (reply.id)}
    <HnCommentView comment={reply} {postUtc} {op} level={level + 1} />
  {/each}
</div>

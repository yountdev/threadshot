<script lang="ts">
  import ArrowUp from "../icons/ArrowUp.svelte";
  import Medal from "../icons/Medal.svelte";
  import PushPin from "../icons/PushPinFill.svelte";

  import { censorSafeHtml } from "../../lib/censorText";
  import { withoutBots } from "../../lib/bots";
  import { formatCount } from "../../lib/format";
  import { editor } from "../../lib/editor.svelte";
  import type { PickEntry } from "../../lib/pickComments";
  import { sanitizeHtml, type SanitizedHtml } from "../../lib/sanitizeHtml";
  import type { MoreChildren, RedditComment } from "../../types/reddit";
  import Avatar from "./Avatar.svelte";
  import Comment from "./Comment.svelte";
  import MoreMarker from "./pick/MoreMarker.svelte";
  import PickToggle from "./pick/PickToggle.svelte";
  import FlairBadge from "./FlairBadge.svelte";
  import Username from "./Username.svelte";

  // `level` is the depth within the image (0 for the first comment shown),
  // not reddit's absolute depth, so permalinks to deep comments still render.
  // `picks` are its replies when they were chosen by hand.
  let {
    data,
    postUtc,
    level = 0,
    picks,
    isKept = true,
  }: {
    data: RedditComment | MoreChildren;
    postUtc: number;
    level?: number;
    picks?: PickEntry<RedditComment>[];
    isKept?: boolean;
  } = $props();

  // Anything that isn't a comment is a "more children" stub, out of scope.
  const comment = $derived(
    data.type === "comment" && (picks || level <= editor.replyDepth) ? data : null
  );
  const timestamp = $derived(
    comment ? editor.commentTimestamp(comment.created_utc, postUtc) : ""
  );
  const replies = $derived(
    comment
      ? withoutBots(comment.replyTree, editor.hideBots)
          .filter((reply) => reply.type === "comment")
          .slice(0, editor.commentReplies)
      : []
  );
  const body: SanitizedHtml = $derived(
    comment
      ? censorSafeHtml(sanitizeHtml(comment.body_html), {
          subreddits: editor.isCensorSubreddits,
          usernames: editor.isCensorUsernames,
          style: editor.redactStyle,
        })
      : sanitizeHtml("")
  );
</script>

{#if comment}
  <div
    class={level === 0
      ? "border-b border-ap-line px-4 py-3"
      : "mt-3 border-s-[3px] ps-3"}
    style:border-inline-start-color={level > 0
      ? `var(--ap-t${((level - 1) % 6) + 1})`
      : undefined}
  >
    <div
      class={["flex items-center justify-between gap-3 text-[13px] leading-5", !isKept && "opacity-40"]}
    >
      <span class="flex min-w-0 flex-wrap items-center gap-x-2">
        {#if editor.isChoosing}
          <PickToggle id={comment.id} {isKept} label={`Keep the comment by ${comment.author}`} />
        {/if}
        {#if editor.showProfileIcons && !editor.isCensorUsernames}
          <Avatar
            name={comment.author}
            src={comment.authorIcon}
          />
        {/if}
        <span class="font-semibold text-ap-muted">
          <Username name={comment.author} prefix="" />
        </span>
        {#if comment.is_submitter}
          <span class="rounded-[3px] bg-ap-line px-1 text-[11px] leading-4 font-semibold text-ap-text">OP</span>
        {/if}
        {#if comment.stickied}
          <span class="inline-flex text-ap-up"><PushPin size={13} aria-hidden="true" /></span>
        {/if}
        {#if comment.flair && !editor.hideUserFlair}
          <FlairBadge flair={comment.flair} />
        {/if}
        <span class="inline-flex items-center gap-0.5 font-medium text-ap-muted">
          <ArrowUp size={13} aria-hidden="true" />
          {formatCount(comment.score)}
        </span>
        {#if comment.awardCount}
          <span class="inline-flex items-center gap-0.5 text-ap-muted">
            <Medal size={13} aria-hidden="true" />
            {comment.awardCount}
          </span>
        {/if}
      </span>
      {#if timestamp}
        <span class="shrink-0 whitespace-nowrap text-ap-muted">{timestamp}</span>
      {/if}
    </div>

    <div dir="auto" class={["md mt-1 text-base leading-[22px]", !isKept && "opacity-40"]}>
      <!-- eslint-disable-next-line svelte/no-at-html-tags -- cleaned by parseThread -->
      {@html body}
    </div>

    {#if picks}
      {#each picks as entry (entry.id)}
        {#if entry.kind === "gap"}
          <MoreMarker count={entry.count} level={level + 1} />
        {:else}
          <Comment
            data={entry.item}
            {postUtc}
            level={level + 1}
            picks={entry.replies}
            isKept={entry.isKept}
          />
        {/if}
      {/each}
    {:else}
      {#each replies as reply (reply.id)}
        <Comment data={reply} {postUtc} level={level + 1} />
      {/each}
    {/if}
  </div>
{/if}

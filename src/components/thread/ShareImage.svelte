<script lang="ts">
  import { editor } from "../../lib/editor.svelte";
  import { pickEntries, type PickNode } from "../../lib/pickComments";
  import { shownComments as pickComments } from "../../lib/shownThread";
  import type {
    MoreChildren,
    RedditComment,
    RedditSubmission,
  } from "../../types/reddit";
  import Comment from "./Comment.svelte";
  import MoreMarker from "./pick/MoreMarker.svelte";
  import Post from "./Post.svelte";
  import SiteLogo from "./SiteLogo.svelte";
  import Watermark from "./Watermark.svelte";

  interface Props {
    id?: string;
    submission: RedditSubmission;
    comments: (RedditComment | MoreChildren)[];
    pickTree?: PickNode<RedditComment>[];
  }

  let { id, submission, comments, pickTree = [] }: Props = $props();

  const shownComments = $derived(pickComments(comments, editor));
  const picks = $derived(
    editor.pickedIds && editor.showComments
      ? pickEntries(pickTree, editor.pickedIds, editor.isChoosing)
      : null
  );
  // With no comments the post's stats are the last line, so the watermark sits
  // beside them and wraps below if they leave no room. Otherwise it gets a row.
  const isPostLast = $derived((picks ?? shownComments).length === 0);
</script>

<!-- A share card, phone width unless the text is long, exported at 3x for crisp type. -->
<div
  {id}
  class="ap relative bg-ap-bg font-export text-left text-ap-text"
  style:width="{editor.cardPixels}px"
  data-theme={editor.theme}
  data-width={editor.cardSize}
>
  {#if editor.showLogo}
    <SiteLogo site="reddit" class="absolute top-5 right-4" />
  {/if}
  <Post {submission} {isPostLast} />

  {#if picks}
    {#each picks as entry (entry.id)}
      {#if entry.kind === "gap"}
        <MoreMarker count={entry.count} />
      {:else}
        <Comment
          data={entry.item}
          postUtc={submission.created_utc}
          picks={entry.replies}
          isKept={entry.isKept}
        />
      {/if}
    {/each}
  {:else}
    {#each shownComments as comment (comment.id)}
      <Comment data={comment} postUtc={submission.created_utc} />
    {/each}
  {/if}

  {#if !editor.hideWatermark && !isPostLast}
    <Watermark class="px-4 py-3 text-right" />
  {/if}
</div>

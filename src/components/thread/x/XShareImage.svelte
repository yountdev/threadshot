<script lang="ts">
  import ChatCircle from "../../icons/ChatCircle.svelte";
  import Heart from "../../icons/HeartFill.svelte";
  import Repeat from "../../icons/Repeat.svelte";
  import Star from "../../icons/StarFill.svelte";

  import { formatCount } from "../../../lib/format";
  import { editor } from "../../../lib/editor.svelte";
  import { CARD_WIDTH } from "../../../lib/frame";
  import { pickEntries, type PickNode } from "../../../lib/pickComments";
  import { shownXReplies } from "../../../lib/shownThread";
  import type { XPost } from "../../../types/x";
  import Avatar from "../Avatar.svelte";
  import MoreMarker from "../pick/MoreMarker.svelte";
  import SiteLogo from "../SiteLogo.svelte";
  import Watermark from "../Watermark.svelte";
  import XBody from "./XBody.svelte";
  import XCommunityNote from "./XCommunityNote.svelte";
  import XName from "./XName.svelte";
  import XReply from "./XReply.svelte";

  // Bluesky and Mastodon posts share this card, with their own logo and favorite star.
  let {
    id,
    post,
    replies,
    site = "x",
    pickTree = [],
  }: {
    id?: string;
    post: XPost;
    replies?: XPost[];
    site?: "x" | "bsky" | "mastodon";
    pickTree?: PickNode<XPost>[];
  } = $props();

  const picks = $derived(
    editor.pickedIds && replies
      ? pickEntries(pickTree, editor.pickedIds, editor.isChoosing)
      : null
  );
  const shownReplies = $derived(
    shownXReplies(replies, editor.xReplySort, editor.xReplyCount)
  );
  const hasBelow = $derived((picks ?? shownReplies).length > 0);

  // Pictures would give people away, so they go with redacted names.
  const showAvatars = $derived(
    editor.showXProfileIcons && !editor.isCensorUsernames
  );
  // The posts above this one in the thread, oldest first, as X shows them.
  const ancestors = $derived.by(() => {
    const chain: XPost[] = [];
    for (let above = editor.showParentPost ? post.parent : undefined; above; above = above.parent) {
      chain.unshift(above);
    }
    return chain;
  });
  const parent = $derived(ancestors.at(-1));
  const timestamp = $derived(editor.timestamp(post.createdUtc));
  const isAuthorHidden = $derived(
    editor.isCensorUsernames && editor.redactStyle === "hide"
  );
</script>

{#snippet avatar(author: XPost["author"])}
  <Avatar
    name={author.handle}
    size={40}
    src={author.avatar}
    isSquare={author.isSquare}
    variant="neutral"
  />
{/snippet}

<!-- The same share card as a Reddit thread, laid out like a post on X. -->
<div
  {id}
  class="ap relative bg-ap-bg font-export text-start text-[15px] text-ap-text"
  style:width="{CARD_WIDTH}px"
  data-theme={editor.theme}
>
  {#if editor.showLogo}
    <SiteLogo {site} size={20} class="absolute top-4 right-4" />
  {/if}
  {#each ancestors as above, index (above.id)}
    {@const aboveTimestamp = editor.commentTimestamp(above.createdUtc, post.createdUtc)}
    <div class={["flex gap-3 px-4", index === 0 ? "pt-4" : "pt-1"]} data-split-first>
      {#if showAvatars}
        <div class="flex shrink-0 flex-col items-center">
          {@render avatar(above.author)}
          <span class="mt-1 w-0.5 min-w-0.5 flex-1 bg-ap-line"></span>
        </div>
      {/if}
      <div class={["min-w-0 flex-1 pb-4", !showAvatars && "border-b border-ap-line"]}>
        <div class={["flex items-center gap-1", index === 0 && editor.showLogo && "pr-7"]}>
          <XName author={above.author} inline />
          {#if aboveTimestamp}
            <span class="shrink-0 text-ap-muted">
              {isAuthorHidden ? aboveTimestamp : `· ${aboveTimestamp}`}
            </span>
          {/if}
        </div>
        <XBody post={above} />
      </div>
    </div>
  {/each}

  <article class={["px-4 pb-3", parent ? "pt-1" : "pt-4"]}>
    <header
      class={["flex items-center gap-3", editor.showLogo && !parent && "pr-8"]}
      data-logo-gap={editor.showLogo ? "" : undefined}
    >
      {#if showAvatars}
        {@render avatar(post.author)}
      {/if}
      <XName author={post.author} />
    </header>

    <XBody {post} isLarge showReplyingTo={!parent} />

    {#if editor.showCommunityNote && post.communityNote}
      <XCommunityNote html={post.communityNote} />
    {/if}

    {#if timestamp}
      <p class="mt-3 text-ap-muted">{timestamp}</p>
    {/if}

    <footer
      class="mt-3 flex flex-wrap items-center gap-x-5 gap-y-1 border-t border-ap-line pt-3 text-[13px] font-medium text-ap-muted"
    >
      <span class="inline-flex items-center gap-1">
        <ChatCircle size={16} aria-hidden="true" />
        {formatCount(post.replies)}
      </span>
      {#if post.reposts !== undefined}
        <span class="inline-flex items-center gap-1">
          <Repeat size={16} aria-hidden="true" />
          {formatCount(post.reposts)}
        </span>
      {/if}
      <span class="inline-flex items-center gap-1">
        {#if site === "mastodon"}
          <span class="text-[#ca8f04]"><Star size={16} aria-hidden="true" /></span>
        {:else}
          <span class="text-[#f91880]"><Heart size={16} aria-hidden="true" /></span>
        {/if}
        {formatCount(post.likes)}
      </span>
      {#if !editor.hideWatermark && !hasBelow}
        <Watermark class="grow text-right" />
      {/if}
    </footer>
  </article>

  {#if picks}
    {#each picks as entry (entry.id)}
      {#if entry.kind === "gap"}
        <MoreMarker count={entry.count} layout="x" />
      {:else}
        <XReply reply={entry.item} {site} postUtc={post.createdUtc} isKept={entry.isKept} />
      {/if}
    {/each}
  {:else}
    {#each shownReplies as reply (reply.id)}
      <XReply {reply} {site} postUtc={post.createdUtc} />
    {/each}
  {/if}

  {#if !editor.hideWatermark && hasBelow}
    <Watermark class="border-t border-ap-line px-4 py-3 text-right" />
  {/if}
</div>

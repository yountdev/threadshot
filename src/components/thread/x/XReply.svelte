<script lang="ts">
  import ChatCircle from "../../icons/ChatCircle.svelte";
  import Heart from "../../icons/Heart.svelte";
  import Star from "../../icons/Star.svelte";

  import { formatCount } from "../../../lib/format";
  import { editor } from "../../../lib/editor.svelte";
  import type { XPost } from "../../../types/x";
  import Avatar from "../Avatar.svelte";
  import PickToggle from "../pick/PickToggle.svelte";
  import XBody from "./XBody.svelte";
  import XName from "./XName.svelte";

  // A reply under the main post, laid out as X lists them.
  let {
    reply,
    site = "x",
    postUtc,
    isKept = true,
  }: {
    reply: XPost;
    site?: "x" | "bsky" | "mastodon";
    postUtc: number;
    isKept?: boolean;
  } = $props();

  const showAvatar = $derived(
    editor.showXProfileIcons && !editor.isCensorUsernames
  );
  const timestamp = $derived(editor.commentTimestamp(reply.createdUtc, postUtc));
  const isAuthorHidden = $derived(
    editor.isCensorUsernames && editor.redactStyle === "hide"
  );
</script>

<div class="flex gap-3 border-t border-ap-line px-4 py-3">
  {#if editor.isChoosing}
    <div class="shrink-0 pt-2.5">
      <PickToggle id={reply.id} {isKept} label={`Keep the reply by @${reply.author.handle}`} />
    </div>
  {/if}
  {#if showAvatar}
    <div class={["shrink-0", !isKept && "opacity-40"]}>
      <Avatar
        name={reply.author.handle}
        size={40}
        src={reply.author.avatar}
        isSquare={reply.author.isSquare}
        variant="neutral"
      />
    </div>
  {/if}
  <div class={["min-w-0 flex-1", !isKept && "opacity-40"]}>
    <div class="flex items-center gap-1">
      <XName author={reply.author} inline />
      {#if timestamp}
        <span class="shrink-0 text-ap-muted">
          {isAuthorHidden ? timestamp : `· ${timestamp}`}
        </span>
      {/if}
    </div>
    <XBody post={reply} />
    <div class="mt-2 flex items-center gap-5 text-[13px] font-medium text-ap-muted">
      <span class="inline-flex items-center gap-1">
        <ChatCircle size={15} aria-hidden="true" />
        {formatCount(reply.replies)}
      </span>
      <span class="inline-flex items-center gap-1">
        {#if site === "mastodon"}
          <Star size={15} aria-hidden="true" />
        {:else}
          <Heart size={15} aria-hidden="true" />
        {/if}
        {formatCount(reply.likes)}
      </span>
    </div>
  </div>
</div>

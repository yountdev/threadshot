<script lang="ts">
  import { censorSafeHtml } from "../../../lib/censorText";
  import { editor } from "../../../lib/editor.svelte";
  import { sanitizeHtml, type SanitizedHtml } from "../../../lib/sanitizeHtml";
  import { xPostHtml, xPostLang } from "../../../lib/xTranslate";
  import type { XPost } from "../../../types/x";
  import Avatar from "../Avatar.svelte";
  import Poll from "../Poll.svelte";

  import XCard from "./XCard.svelte";
  import XMediaGrid from "./XMediaGrid.svelte";
  import XName from "./XName.svelte";
  import XTranslatedNote from "./XTranslatedNote.svelte";

  let {
    post,
    quotedBy,
    isEditable = false,
  }: { post: XPost; quotedBy: XPost; isEditable?: boolean } = $props();

  const timestamp = $derived(
    editor.commentTimestamp(post.createdUtc, quotedBy.createdUtc)
  );
  const isAuthorHidden = $derived(
    editor.isCensorUsernames && editor.redactStyle === "hide"
  );
  const lang = $derived(xPostLang(post, editor));
  const body: SanitizedHtml = $derived(
    censorSafeHtml(sanitizeHtml(xPostHtml(post, editor)), {
      usernames: false,
      subreddits: false,
      handles: editor.isCensorUsernames,
      style: editor.redactStyle,
    })
  );
</script>

<div class="overflow-hidden rounded-2xl border border-ap-line">
  <div class="px-3 pt-2.5 pb-3">
    <div class="flex items-center gap-1.5 text-[14px]">
      {#if editor.showXProfileIcons && !editor.isCensorUsernames}
        <Avatar
          name={post.author.handle}
          src={post.author.avatar}
          isSquare={post.author.isSquare}
          variant="neutral"
        />
      {/if}
      <XName author={post.author} inline />
      {#if timestamp}
        <span class="shrink-0 text-ap-muted">
          {isAuthorHidden ? timestamp : `· ${timestamp}`}
        </span>
      {/if}
    </div>
    {#if body}
      <div dir="auto" {lang} class="md mt-1 text-[15px] leading-5">
        <!-- eslint-disable-next-line svelte/no-at-html-tags -- cleaned by sanitizeHtml -->
        {@html body}
      </div>
      <XTranslatedNote {post} />
    {/if}
    {#if post.poll}
      <div class="mt-2"><Poll poll={post.poll} variant="x" compact /></div>
    {/if}
  </div>
  {#if post.media.length}
    <XMediaGrid media={post.media} {isEditable} isFlush />
  {:else if post.card}
    <XCard card={post.card} isFlush />
  {/if}
</div>

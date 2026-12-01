<script lang="ts">
  // Offered under a link no site claims: many Mastodon servers have their own
  // domain, so only the visitor can say a link is one.
  let { path, class: className = "" }: { path: string; class?: string } = $props();
</script>

<div class={["flex flex-col items-start gap-2", className]}>
  <p class="text-sm text-ink-2">
    On a Mastodon server with its own domain? Threadshot can ask that server for
    the post.
  </p>
  <a class="btn btn-secondary btn-sm" href={path}>Try as a Mastodon post</a>
</div>

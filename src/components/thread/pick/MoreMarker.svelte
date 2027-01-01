<script lang="ts">
  import { moreLabel } from "../../../lib/pickComments";

  // Where hand-picked replies skip some, so the image stays honest about it.
  let {
    count,
    level = 0,
    layout = "thread",
  }: { count: number; level?: number; layout?: "thread" | "x" } = $props();
</script>

<div
  class={[
    "text-[13px] leading-5 text-ap-muted italic",
    layout === "x"
      ? "border-t border-ap-line px-4 py-2"
      : level === 0
        ? "border-b border-ap-line px-4 py-2"
        : "mt-3 border-s-[3px] ps-3",
  ]}
  style:border-inline-start-color={layout === "thread" && level > 0
    ? `var(--ap-t${((level - 1) % 6) + 1})`
    : undefined}
  data-more-marker
>
  {moreLabel(count, layout === "thread" && level === 0 ? "comment" : "reply")}
</div>

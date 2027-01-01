<script lang="ts">
  import { formatCount } from "../../lib/format";
  import { pollDisplay } from "../../lib/pollData";
  import type { Poll } from "../../types/poll";

  let {
    poll,
    variant = "x",
    compact = false,
  }: { poll: Poll; variant?: "x" | "hn"; compact?: boolean } = $props();

  const display = $derived(pollDisplay(poll));
  const footerParts = $derived.by(() => {
    const parts: string[] = [];
    if (display.showResults && display.total !== undefined) {
      parts.push(
        variant === "hn"
          ? `${formatCount(display.total)} ${display.total === 1 ? "point" : "points"}`
          : `${formatCount(display.total)} ${display.total === 1 ? "vote" : "votes"}`
      );
    }
    if (display.isPartial) {
      parts.push("Partial results");
    }
    if (poll.status && !(display.isPartial && /^final results$/i.test(poll.status.trim()))) {
      parts.push(poll.status);
    }
    return parts;
  });
</script>

<div class="w-full" data-poll={variant}>
  <ul class={compact ? "space-y-1" : "space-y-1.5"}>
    {#each poll.choices as choice, index (index)}
      {@const votes = choice.votes}
      {@const isWinner =
        display.showResults && typeof votes === "number" && votes > 0 && votes === display.maxVotes}
      {@const barWidth =
        display.showResults && display.total && typeof votes === "number" && votes > 0
          ? Math.min(100, Math.round((votes / display.total) * 1000) / 10)
          : 0}
      <li
        class={[
          "relative overflow-hidden border border-ap-line",
          compact ? "rounded-lg" : "rounded-xl",
        ]}
      >
        {#if barWidth > 0}
          <div
            class={[
              "pointer-events-none absolute inset-y-0 left-0",
              isWinner
                ? variant === "hn"
                  ? "bg-ap-up/20"
                  : "bg-ap-link/20"
                : "bg-ap-line/60",
            ]}
            style:width="{barWidth}%"
          ></div>
        {/if}
        <div
          class={[
            "relative flex items-baseline justify-between gap-2 text-ap-text",
            compact ? "px-2.5 py-1 text-[13px] leading-4" : "px-3 py-1.5 text-[15px] leading-5",
          ]}
        >
          <span class={["min-w-0 break-words", isWinner && "font-semibold"]}>{choice.label}</span>
          {#if variant === "x"}
            {#if display.showResults && display.total && typeof votes === "number"}
              <span
                class={[
                  "shrink-0 tabular-nums",
                  isWinner ? "font-semibold text-ap-text" : "text-ap-muted",
                ]}
              >
                {Math.round((votes / display.total) * 100)}%
              </span>
            {:else if display.isPartial && typeof votes === "number"}
              <span class="shrink-0 text-ap-muted tabular-nums">
                {formatCount(votes)} {votes === 1 ? "vote" : "votes"}
              </span>
            {/if}
          {:else if typeof votes === "number"}
            <span
              class={[
                "shrink-0 tabular-nums",
                isWinner ? "font-semibold text-ap-text" : "text-ap-muted",
              ]}
            >
              {formatCount(votes)} {votes === 1 ? "pt" : "pts"}
            </span>
          {/if}
        </div>
      </li>
    {/each}
  </ul>

  {#if footerParts.length}
    <p
      class={[
        "flex flex-wrap items-center gap-x-1.5 text-ap-muted tabular-nums",
        compact ? "mt-1.5 text-[12px]" : "mt-2 text-[13px]",
      ]}
    >
      {#each footerParts as part, index (index)}
        {#if index > 0}
          <span aria-hidden="true">·</span>
        {/if}
        <span>{part}</span>
      {/each}
    </p>
  {/if}
</div>

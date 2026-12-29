<script lang="ts">
  import { formatCount } from "../../lib/format";
  import type { Poll } from "../../types/poll";

  let {
    poll,
    variant = "x",
    compact = false,
  }: { poll: Poll; variant?: "x" | "hn"; compact?: boolean } = $props();

  const total = $derived(
    poll.totalVotes ??
      poll.choices.reduce((sum, choice) => sum + (choice.votes ?? 0), 0)
  );
  const hasVotes = $derived(
    total > 0 && poll.choices.some((choice) => typeof choice.votes === "number" && choice.votes > 0)
  );
  const maxVotes = $derived(
    hasVotes ? Math.max(...poll.choices.map((choice) => choice.votes ?? 0)) : 0
  );
  const totalLabel = $derived(
    variant === "hn"
      ? `${formatCount(total)} ${total === 1 ? "point" : "points"}`
      : `${formatCount(total)} ${total === 1 ? "vote" : "votes"}`
  );
</script>

<div class="w-full" data-poll={variant}>
  <ul class={compact ? "space-y-1" : "space-y-1.5"}>
    {#each poll.choices as choice, index (index)}
      {@const votes = choice.votes}
      {@const isWinner = hasVotes && typeof votes === "number" && votes > 0 && votes === maxVotes}
      {@const barWidth =
        hasVotes && typeof votes === "number" && votes > 0
          ? Math.min(100, Math.round((votes / total) * 1000) / 10)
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
            {#if hasVotes && typeof votes === "number"}
              <span
                class={[
                  "shrink-0 tabular-nums",
                  isWinner ? "font-semibold text-ap-text" : "text-ap-muted",
                ]}
              >
                {Math.round((votes / total) * 100)}%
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

  {#if hasVotes || poll.status}
    <p
      class={[
        "flex flex-wrap items-center gap-x-1.5 text-ap-muted tabular-nums",
        compact ? "mt-1.5 text-[12px]" : "mt-2 text-[13px]",
      ]}
    >
      {#if hasVotes}
        <span>{totalLabel}</span>
      {/if}
      {#if hasVotes && poll.status}
        <span aria-hidden="true">·</span>
      {/if}
      {#if poll.status}
        <span>{poll.status}</span>
      {/if}
    </p>
  {/if}
</div>

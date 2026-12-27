<script lang="ts">
  import type { Snippet } from "svelte";

  import { editor } from "../../lib/editor.svelte";
  import { radioGroupKeys, radioTabIndex } from "../../lib/radioKeys";
  import { BUILT_IN_STYLES, findStyle, type StylePreset } from "../../lib/stylePresets";

  let {
    savedStyles = [],
    actions,
  }: {
    // An account's own styles, shown first under "Your styles".
    savedStyles?: readonly StylePreset[];
    // Room under the tiles for actions such as saving the current style.
    actions?: Snippet;
  } = $props();

  const groups = $derived(
    [
      { label: "Your styles", styles: savedStyles },
      { label: "Styles", styles: BUILT_IN_STYLES },
    ].filter((group) => group.styles.length)
  );
  const active = $derived(
    findStyle(editor.styleSettings, [...savedStyles, ...BUILT_IN_STYLES])
  );
</script>

<section class="box p-4" aria-labelledby="style-heading">
  <div class="flex items-baseline justify-between gap-3">
    <h2 id="style-heading" class="text-sm font-semibold">Style</h2>
    <p class="text-sm text-ink-2" aria-live="polite">
      {active ? active.name : "Custom"}
    </p>
  </div>
  {#each groups as group (group.label)}
    {@const checkedIndex = group.styles.findIndex((style) => style.id === active?.id)}
    {#if groups.length > 1}
      <h3 class="pt-3 text-sm text-ink-2">{group.label}</h3>
    {/if}
    <div
      class="grid grid-cols-4 gap-2 pt-2"
      aria-label={group.label}
      {@attach radioGroupKeys}
      role="radiogroup"
    >
      {#each group.styles as style, index (style.id)}
        {@const isChecked = style.id === active?.id}
        <button
          class="group flex min-w-0 cursor-pointer flex-col items-stretch gap-1 text-left"
          aria-checked={isChecked}
          onclick={() => editor.applyStyle(style)}
          title={style.name}
          role="radio"
          tabindex={radioTabIndex(index, checkedIndex)}
          type="button"
        >
          <span
            class={[
              "flex aspect-[4/3] items-center justify-center overflow-hidden rounded-ui border-2 transition-colors duration-150",
              isChecked ? "border-accent" : "border-control-border group-hover:border-ink-2",
            ]}
            style:background={style.swatch.background}
            aria-hidden="true"
          >
            <span
              class={[
                "flex flex-col gap-1 rounded-xs p-1.5",
                style.swatch.isFramed ? "w-3/5" : "w-4/5",
                style.swatch.card === "dark" ? "bg-ink" : "bg-white",
              ]}
            >
              <span
                class={[
                  "h-1 w-1/2 rounded-full",
                  style.swatch.card === "dark" ? "bg-white/70" : "bg-ink/70",
                ]}
              ></span>
              <span
                class={[
                  "h-1 w-full rounded-full",
                  style.swatch.card === "dark" ? "bg-white/35" : "bg-ink/25",
                ]}
              ></span>
              {#if !style.swatch.isBare}
                <span
                  class={[
                    "h-1 w-3/4 rounded-full",
                    style.swatch.card === "dark" ? "bg-white/35" : "bg-ink/25",
                  ]}
                ></span>
              {/if}
            </span>
          </span>
          <span
            class={[
              "truncate text-sm",
              isChecked ? "font-semibold text-ink" : "text-ink-2 group-hover:text-ink",
            ]}
          >
            {style.name}
          </span>
        </button>
      {/each}
    </div>
  {/each}
  {@render actions?.()}
</section>

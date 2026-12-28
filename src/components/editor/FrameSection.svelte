<script lang="ts">
  import CaretDown from "phosphor-svelte/lib/CaretDown";

  import { editor } from "../../lib/editor.svelte";
  import { FRAME_SWATCHES, isFrameSwatch, presetById, RATIO_PRESETS, SOCIAL_PRESETS } from "../../lib/frame";
  import { radioGroupKeys, radioTabIndex } from "../../lib/radioKeys";
  import Range from "../ui/Range.svelte";
  import Segmented from "../ui/Segmented.svelte";
  import Switch from "../ui/Switch.svelte";
  import SettingsSection from "./SettingsSection.svelte";

  let { hasBlurImage }: { hasBlurImage: boolean } = $props();

  const frameBackgrounds = [
    { value: "color", text: "Color" },
    { value: "blur", text: "Blurred picture" },
  ] as const;
  // Posts without a picture have nothing to blur, so they use the color.
  const isFrameBlur = $derived(editor.frameBackground === "blur" && hasBlurImage);
  const framePixels = $derived(presetById(editor.framePreset).pixels);
  const swatchIndex = $derived(
    FRAME_SWATCHES.findIndex((swatch) => swatch.value === editor.frameColor),
  );
  // The color picker only takes plain hex colors, so gradients show as white.
  const pickerColor = $derived(
    /^#[0-9a-f]{6}$/i.test(editor.frameColor) ? editor.frameColor : "#ffffff"
  );

  const frameSummary = $derived(
    editor.frameEnabled ? presetById(editor.framePreset).text : "Off"
  );
</script>

<SettingsSection title="Frame" summary={frameSummary}>
  <Switch label="Add a frame" bind:checked={editor.frameEnabled} />
  {#if editor.frameEnabled}
    <label class="option-row">
      <span class="text-sm">Size</span>
      <span class="relative w-44 pointer-coarse:w-52">
        <select
          class="field option-control w-full appearance-none pr-6 pl-2 text-sm pointer-coarse:text-base"
          bind:value={editor.framePreset}
        >
          <optgroup label="Social media">
            {#each SOCIAL_PRESETS as preset (preset.id)}
              <option value={preset.id}>{preset.text}</option>
            {/each}
          </optgroup>
          <optgroup label="Aspect ratio">
            {#each RATIO_PRESETS as preset (preset.id)}
              <option value={preset.id}>{preset.text}</option>
            {/each}
          </optgroup>
        </select>
        <span
          class="pointer-events-none absolute inset-y-0 right-1.5 flex items-center"
        >
          <CaretDown size={14} weight="bold" aria-hidden="true" />
        </span>
      </span>
    </label>
    {#if framePixels}
      <p class="pb-1 text-right text-sm text-ink-2 tabular-nums">
        {framePixels[0]} × {framePixels[1]} px
      </p>
    {/if}
    {#if hasBlurImage}
      <Segmented
        label="Background"
        options={frameBackgrounds}
        bind:value={editor.frameBackground}
      />
    {/if}
    {#if isFrameBlur}
      <Range label="Blur" max={60} min={4} bind:value={editor.frameBlur} />
      <Range
        label="Darken"
        max={80}
        min={0}
        unit="%"
        bind:value={editor.frameDim}
      />
    {:else}
      <div class="flex flex-wrap items-center gap-2 py-2">
        <div
          class="flex flex-wrap gap-2"
          aria-label="Frame color"
          {@attach radioGroupKeys}
          role="radiogroup"
        >
          {#each FRAME_SWATCHES as swatch, index (swatch.value)}
            <button
              class={[
                "size-7 cursor-pointer rounded-full border-2 pointer-coarse:size-9 transition-colors duration-150",
                editor.frameColor === swatch.value ? "border-accent" : "border-control-border hover:border-ink-2",
              ]}
              style:background={swatch.value}
              aria-checked={editor.frameColor === swatch.value}
              aria-label={swatch.name}
              onclick={() => (editor.frameColor = swatch.value)}
              role="radio"
              tabindex={radioTabIndex(index, swatchIndex)}
              title={swatch.name}
              type="button"
            ></button>
          {/each}
        </div>
        <label
          class={[
            "relative flex size-7 cursor-pointer items-center justify-center overflow-hidden rounded-full border-2 transition-colors duration-150 pointer-coarse:size-9 has-focus-visible:outline-2 has-focus-visible:outline-offset-2 has-focus-visible:outline-accent",
            isFrameSwatch(editor.frameColor)
              ? "border-control-border hover:border-ink-2"
              : "border-accent",
          ]}
          style:background="conic-gradient(#ff4f4f, #f4c542, #2f9e6e, #1d9bf0, #7c4dff, #ff4f81, #ff4f4f)"
          title="Custom color"
        >
          <span class="sr-only">Custom color</span>
          <input
            class="absolute inset-0 size-full cursor-pointer opacity-0"
            oninput={(event) => (editor.frameColor = event.currentTarget.value)}
            type="color"
            value={pickerColor}
          />
        </label>
      </div>
    {/if}
    <Range label="Padding" max={160} min={0} step={4} bind:value={editor.framePadding} />
    <Range label="Corners" max={40} min={0} bind:value={editor.frameRadius} />
    <Switch label="Shadow" bind:checked={editor.frameShadow} />
  {/if}
</SettingsSection>

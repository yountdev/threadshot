<script lang="ts">
  import { onMount } from "svelte";

  import { account } from "../lib/account.svelte";
  import { DEFAULTS_KEY, storeReopenSettings } from "../lib/savedOptions";
  import { describeStyle, type Style } from "../lib/styleCode";

  let { style }: { style: Style } = $props();

  const lines = $derived(describeStyle(style));
  const isDark = $derived(style.theme === "dark");
  const isBlur = $derived(style.frameBackground === "blur");

  // The next post opened in this tab, by link, paste or sample, uses the style.
  onMount(() => {
    storeReopenSettings(style);
    account.load();
  });

  let saveResult = $state<"account" | "browser" | "account-failed" | "failed" | null>(null);
  const save = async () => {
    let isLocal = true;
    try {
      localStorage.setItem(DEFAULTS_KEY, JSON.stringify(style));
    } catch {
      isLocal = false;
    }
    if (account.isSignedIn) {
      const isSaved = await account.saveSettings(style);
      saveResult = isSaved ? "account" : isLocal ? "account-failed" : "failed";
    } else {
      saveResult = isLocal ? "browser" : "failed";
    }
  };
</script>

<div class="mx-auto grid max-w-[1280px] gap-10 px-4 py-10 md:grid-cols-2 md:gap-12 md:py-16 lg:px-8">
  <section class="flex min-w-0 flex-col items-start gap-6">
    <h1 class="heading text-4xl leading-[1.02] sm:text-5xl">Use this style</h1>
    <p class="max-w-xl text-lg leading-relaxed text-ink-2">
      Someone shared their Threadshot settings. The next post you open in this tab
      uses them. Paste a post link anywhere on this page, or try them on a sample.
    </p>
    <ul class="flex flex-col gap-1 text-ink">
      {#each lines as line (line)}
        <li class="before:mr-2 before:text-accent before:content-['■']">{line}</li>
      {/each}
    </ul>
    <div class="flex flex-wrap gap-3">
      <a class="btn btn-primary" href="/generate?sample=x">Try it on a sample post</a>
      <button class="btn btn-secondary" onclick={save} type="button">
        <span aria-live="polite">
          {#if saveResult === "account"}
            Saved to your account
          {:else if saveResult === "browser"}
            Saved to this browser
          {:else if saveResult === "account-failed"}
            Saved to this browser only
          {:else if saveResult === "failed"}
            Could not save: storage is blocked
          {:else}
            Save as my default
          {/if}
        </span>
      </button>
    </div>
  </section>

  <div
    aria-hidden="true"
    class="flex aspect-[4/5] w-full max-w-md items-center justify-center self-center justify-self-center border-2 border-ink"
    style:background={style.frameEnabled ? (isBlur ? "linear-gradient(160deg, #5b6670, #1d242b)" : String(style.frameColor)) : "var(--color-canvas)"}
    style:padding="{style.frameEnabled ? Math.max(16, Number(style.framePadding)) : 32}px"
  >
    <div
      class="flex w-full flex-col gap-3 p-5"
      class:shadow-xl={style.frameEnabled && style.frameShadow}
      style:background={isDark ? "#000000" : "#ffffff"}
      style:border-radius="{style.frameEnabled ? Number(style.frameRadius) : 0}px"
    >
      <div class="flex items-center gap-3">
        <div class="size-10 rounded-full" style:background={isDark ? "#333a40" : "#d3d9df"}></div>
        <div class="flex flex-col gap-1.5">
          <div class="h-2.5 w-24 rounded" style:background={isDark ? "#e7e9ea" : "#0f1419"}></div>
          <div class="h-2 w-16 rounded" style:background={isDark ? "#71767b" : "#8b98a5"}></div>
        </div>
      </div>
      <div class="h-2.5 w-full rounded" style:background={isDark ? "#e7e9ea" : "#0f1419"}></div>
      <div class="h-2.5 w-11/12 rounded" style:background={isDark ? "#e7e9ea" : "#0f1419"}></div>
      <div class="h-2.5 w-2/3 rounded" style:background={isDark ? "#e7e9ea" : "#0f1419"}></div>
      <div class="h-2 w-20 rounded" style:background={isDark ? "#71767b" : "#8b98a5"}></div>
    </div>
  </div>
</div>

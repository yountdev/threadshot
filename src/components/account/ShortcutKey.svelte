<script lang="ts">
  import { account, errorMessage } from "../../lib/account.svelte";

  let { day }: { day: (ms: number) => string } = $props();

  let newKey = $state<string | null>(null);
  let isBusy = $state(false);
  let isConfirmingRemove = $state(false);
  let error = $state("");
  let copyState = $state<"idle" | "copied" | "failed">("idle");

  const info = $derived(account.user?.shortcutKey ?? null);

  const run = async (task: () => Promise<unknown>) => {
    isBusy = true;
    error = "";
    try {
      await task();
    } catch (problem) {
      error = errorMessage(problem);
    } finally {
      isBusy = false;
    }
  };

  const make = () =>
    run(async () => {
      newKey = await account.newShortcutKey();
      copyState = "idle";
    });

  const remove = () =>
    run(async () => {
      await account.removeShortcutKey();
      newKey = null;
      isConfirmingRemove = false;
    });

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(newKey ?? "");
      copyState = "copied";
    } catch {
      copyState = "failed";
    }
  };
</script>

<section class="flex flex-col gap-3">
  <h2 class="heading text-2xl">Siri Shortcut key</h2>
  <p class="text-ink-2">
    Express Mode in the <a class="link" href="/#shortcut">Siri Shortcut</a> skips the editor and goes
    straight to the Share sheet with the image. It signs in with this key. Paste it into the
    <span class="font-semibold">Shortcut key</span> field at the top of the shortcut, then turn
    on <span class="font-semibold">Express Mode</span>.
    <a class="link" href="/docs/express-mode">Step-by-step guide</a>
  </p>
  <div class="panel">
    <div class="setting-row flex-wrap items-center">
      <div class="flex flex-col gap-1">
        <span class="font-semibold">{info ? "Key made" : "No key yet"}</span>
        <span class="text-sm text-ink-2">
          {info
            ? `Made ${day(info.createdAt)}${info.lastUsedAt ? ` · last used ${day(info.lastUsedAt)}` : " · not used yet"}. A new key replaces this one.`
            : "Anyone with the key can make images with your account, so keep it to yourself."}
        </span>
      </div>
      <div class="flex flex-wrap gap-2">
        {#if isConfirmingRemove}
          <button class="btn btn-primary btn-sm" disabled={isBusy} onclick={remove} type="button">
            Yes, remove it
          </button>
          <button class="btn btn-secondary btn-sm" onclick={() => (isConfirmingRemove = false)} type="button">
            Keep it
          </button>
        {:else}
          <button class="btn btn-secondary btn-sm" disabled={isBusy} onclick={make} type="button">
            {info ? "Make a new key" : "Make a key"}
          </button>
          {#if info}
            <button
              class="btn btn-secondary btn-sm"
              disabled={isBusy}
              onclick={() => (isConfirmingRemove = true)}
              type="button"
            >
              Remove
            </button>
          {/if}
        {/if}
      </div>
    </div>
    {#if newKey}
      <div class="setting-row flex-col items-stretch gap-3">
        <p class="font-semibold">Copy it now. It won't be shown again.</p>
        <code class="border border-line bg-canvas p-3 font-mono text-sm break-all select-all" translate="no">
          {newKey}
        </code>
        <button class="btn btn-secondary btn-sm self-start" onclick={copy} type="button">
          <span aria-live="polite">
            {copyState === "copied" ? "Copied" : copyState === "failed" ? "Couldn't copy" : "Copy key"}
          </span>
        </button>
      </div>
    {/if}
    {#if error}
      <p class="setting-row font-semibold" role="alert">{error}</p>
    {/if}
  </div>
</section>

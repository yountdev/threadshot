<script lang="ts">
  import { onMount } from "svelte";

  import { account, errorMessage, type PhotoUploadSettings } from "../../lib/account.svelte";
  import Spinner from "../ui/Spinner.svelte";

  let photo = $state<PhotoUploadSettings | null>(null);
  let photoUrl = $state("");
  let photoKey = $state("");
  let isBusy = $state(false);
  let error = $state("");

  const show = (settings: PhotoUploadSettings) => {
    photo = settings;
    photoUrl = settings.usingDefaultUrl ? "" : (settings.url ?? "");
    photoKey = "";
  };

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

  onMount(() => run(async () => show(await account.photoUploadSettings())));

  const save = (event: SubmitEvent) => {
    event.preventDefault();
    const change: { url: string | null; key?: string } = { url: photoUrl.trim() || null };
    if (photoKey.trim()) {
      change.key = photoKey.trim();
    }
    return run(async () => show(await account.savePhotoUploadSettings(change)));
  };

  const reset = () => run(async () => show(await account.savePhotoUploadSettings({ url: null, key: null })));
</script>

{#if photo}
  <form class="panel" onsubmit={save}>
    <div class="setting-row flex-col items-stretch gap-2">
      <label class="font-semibold" for="photo-url">Upload URL</label>
      <input
        id="photo-url"
        class="field"
        autocomplete="off"
        maxlength="500"
        placeholder={photo.defaultUrl ?? "https://"}
        spellcheck="false"
        type="url"
        bind:value={photoUrl}
      />
      <span class="text-sm text-ink-2">Leave empty to use the server default.</span>
    </div>
    <div class="setting-row flex-col items-stretch gap-2">
      <label class="font-semibold" for="photo-key">Key</label>
      <input
        id="photo-key"
        class="field"
        autocomplete="off"
        maxlength="200"
        spellcheck="false"
        type="password"
        bind:value={photoKey}
      />
      <span class="text-sm text-ink-2">
        {photo.hasKey ? (photo.usingDefaultKey ? "Using server default" : "Saved") : "Not set"}.
        Enter a new key to replace it.
      </span>
    </div>
    <div class="setting-row flex-wrap items-center">
      <button class="btn btn-primary btn-sm" disabled={isBusy} type="submit">Save</button>
      <button class="btn btn-secondary btn-sm" disabled={isBusy} onclick={reset} type="button">
        Reset to default
      </button>
    </div>
  </form>
{:else if !error}
  <p class="flex items-center gap-3 text-ink-2" role="status"><Spinner />Loading…</p>
{/if}

{#if error}
  <p class="font-semibold text-accent" role="alert">{error}</p>
{/if}

<script lang="ts">
  import { account, errorMessage, type PhotoUploadSettings } from "../../lib/account.svelte";
  import Spinner from "../ui/Spinner.svelte";
  import Switch from "../ui/Switch.svelte";

  let enabled = $state(false);
  let photo = $state<PhotoUploadSettings | null>(null);
  let photoUrl = $state("");
  let photoKey = $state("");
  let isBusy = $state(false);
  let error = $state("");

  $effect(() => {
    if (account.user) {
      enabled = account.user.photoUploadEnabled;
    }
  });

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

  $effect(() => {
    if (enabled && !photo) {
      run(async () => show(await account.photoUploadSettings()));
    }
  });

  // Optimistic, reverted if the save fails so the switch matches what's stored.
  const toggle = (value: boolean) => {
    const previous = enabled;
    enabled = value;
    return run(async () => {
      try {
        await account.setPhotoUploadEnabled(value);
      } catch (problem) {
        enabled = previous;
        throw problem;
      }
    });
  };

  const save = (event: SubmitEvent) => {
    event.preventDefault();
    const change: { url: string | null; key?: string } = { url: photoUrl.trim() || null };
    if (photoKey.trim()) {
      change.key = photoKey.trim();
    }
    return run(async () => show(await account.savePhotoUploadSettings(change)));
  };

  const clear = () => run(async () => show(await account.savePhotoUploadSettings({ url: null, key: null })));

  const keyNote = (settings: PhotoUploadSettings) =>
    settings.hasKey ? (settings.usingDefaultKey ? "Using the server default." : "Saved.") : "Not set.";
</script>

<section class="flex scroll-mt-16 flex-col gap-3 lg:scroll-mt-8" id="photos">
  <h2 class="heading text-2xl">Photo service</h2>
  <form class="panel" onsubmit={save}>
    <div class="setting-row">
      <Switch
        label="Upload to a photo service"
        description="Adds an Upload to photo service button to the editor. It sends the image to the service you set up here and copies the link it sends back."
        bind:checked={() => enabled, toggle}
        disabled={isBusy}
      />
    </div>
    {#if enabled && photo}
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
        <span class="text-sm text-ink-2">
          {photo.defaultUrl
            ? "Leave empty to use the server default."
            : "The image is sent as a form upload with your key as a Bearer token."}
        </span>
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
        <span class="text-sm text-ink-2">{keyNote(photo)} Enter a new key to replace it.</span>
      </div>
      <div class="setting-row flex-wrap items-center">
        <button class="btn btn-primary btn-sm" disabled={isBusy} type="submit">Save</button>
        <button class="btn btn-secondary btn-sm" disabled={isBusy} onclick={clear} type="button">
          {photo.defaultUrl ? "Reset to default" : "Clear"}
        </button>
      </div>
    {:else if enabled && !error}
      <p class="setting-row flex items-center gap-3 text-ink-2" role="status"><Spinner />Loading…</p>
    {/if}
  </form>
  {#if error}
    <p class="font-semibold text-accent" role="alert">{error}</p>
  {/if}
</section>

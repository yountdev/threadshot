<script lang="ts">
  import { account, errorMessage, type PhotoUploadSettings } from "../../lib/account.svelte";
  import { createAnnouncer } from "../../lib/announcer.svelte";
  import FormField from "../ui/FormField.svelte";
  import LiveRegion from "../ui/LiveRegion.svelte";
  import Spinner from "../ui/Spinner.svelte";
  import Switch from "../ui/Switch.svelte";

  const announcer = createAnnouncer();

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
      return true;
    } catch (problem) {
      error = errorMessage(problem);
      return false;
    } finally {
      isBusy = false;
    }
  };

  $effect(() => {
    if (enabled && !photo) {
      void run(async () => show(await account.photoUploadSettings()));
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

  const save = async (event: SubmitEvent) => {
    event.preventDefault();
    const change: { url: string | null; key?: string } = { url: photoUrl.trim() || null };
    if (photoKey.trim()) {
      change.key = photoKey.trim();
    }
    if (await run(async () => show(await account.savePhotoUploadSettings(change)))) {
      announcer.announce("Saved");
    }
  };

  const clear = async () => {
    const hasDefault = Boolean(photo?.defaultUrl);
    if (await run(async () => show(await account.savePhotoUploadSettings({ url: null, key: null })))) {
      announcer.announce(hasDefault ? "Settings reset" : "Settings cleared");
    }
  };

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
      <FormField
        id="photo-url"
        label="Upload URL"
        hint={photo.defaultUrl
          ? "Leave empty to use the server default."
          : "The image is sent as a form upload with your key as a Bearer token."}
        externalErrorId={error ? "photo-upload-error" : undefined}
        isInvalid={Boolean(error)}
        class="setting-row flex-col items-stretch gap-2"
        labelClass="font-semibold"
      >
        {#snippet children({ id, describedBy, invalid })}
          <input
            {id}
            class="field"
            aria-describedby={describedBy}
            aria-invalid={invalid}
            autocomplete="off"
            maxlength="500"
            placeholder={photo?.defaultUrl ?? "https://"}
            spellcheck="false"
            type="url"
            bind:value={photoUrl}
          />
        {/snippet}
      </FormField>
      <FormField
        id="photo-key"
        label="Key"
        hint={`${keyNote(photo)} Enter a new key to replace it.`}
        externalErrorId={error ? "photo-upload-error" : undefined}
        isInvalid={Boolean(error)}
        class="setting-row flex-col items-stretch gap-2"
        labelClass="font-semibold"
      >
        {#snippet children({ id, describedBy, invalid })}
          <input
            {id}
            class="field"
            aria-describedby={describedBy}
            aria-invalid={invalid}
            autocomplete="off"
            maxlength="200"
            spellcheck="false"
            type="password"
            bind:value={photoKey}
          />
        {/snippet}
      </FormField>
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
  <LiveRegion message={announcer.message} />
  {#if error}
    <p id="photo-upload-error" class="font-semibold text-accent" role="alert">{error}</p>
  {/if}
</section>

<script lang="ts">
  import { validateCredentials, type CredentialError } from "../lib/credentialRules";
  import { credentials } from "../lib/credentials.svelte";
  import FormField from "./ui/FormField.svelte";

  // Show the form even when a key is saved, e.g. after Reddit rejected it.
  // On the home page it sits in a panel that already says what it is for.
  let {
    editing = false,
    isEmbedded = false,
  }: { editing?: boolean; isEmbedded?: boolean } = $props();

  let clientId = $state("");
  let clientSecret = $state("");
  let error = $state<CredentialError | null>(null);
  let isChanging = $state(false);

  const isConnected = $derived(
    credentials.value !== null && !isChanging && !editing
  );

  const mask = (id: string) =>
    id.length > 8 ? `${id.slice(0, 4)}…${id.slice(-3)}` : id;

  const save = (event: SubmitEvent) => {
    event.preventDefault();
    const id = clientId.trim();
    const secret = clientSecret.trim();
    const problem = validateCredentials(id, secret || undefined);
    if (problem) {
      error = problem;
      return;
    }
    credentials.save({ clientId: id, clientSecret: secret || undefined });
    clientId = "";
    clientSecret = "";
    error = null;
    isChanging = false;
  };
</script>

{#if isConnected && credentials.value}
  <div
    class={[
      "flex flex-wrap items-center justify-between gap-3",
      !isEmbedded && "box p-4",
    ]}
  >
    <p class="text-sm">
      Connected with client ID
      <span class="font-semibold">{mask(credentials.value.clientId)}</span>
    </p>
    <div class="flex gap-2">
      <button
        class="btn btn-secondary"
        onclick={() => (isChanging = true)}
        type="button"
      >
        Change
      </button>
      <button
        class="btn btn-secondary"
        onclick={() => credentials.forget()}
        type="button"
      >
        Forget my key
      </button>
    </div>
  </div>
{:else}
  <form
    class={["flex flex-col gap-3", !isEmbedded && "box p-4"]}
    onsubmit={save}
    novalidate
  >
    {#if !isEmbedded}
      <h2 class="heading text-xl">
        Connect your Reddit app
      </h2>
      <p class="text-sm text-ink-2">
        Threadshot reads posts through Reddit's API using your own app, so
        nobody else's key is involved. Paste your app's client ID below.
      </p>
    {/if}

    <FormField
      label="Client ID"
      error={error?.field === "clientId" ? error.message : undefined}
    >
      {#snippet children({ id, describedBy, invalid })}
        <div class="flex flex-col gap-2 sm:flex-row">
          <input
            {id}
            class="field sm:flex-1"
            aria-describedby={describedBy}
            aria-invalid={invalid}
            autocapitalize="off"
            autocomplete="off"
            bind:value={clientId}
            spellcheck="false"
            type="text"
          />
          <a
            class="btn btn-secondary sm:shrink-0"
            href="/docs/get-a-key"
            rel="noopener"
            target="_blank"
          >
            How to get a key<span class="sr-only"> (opens in a new tab)</span>
          </a>
        </div>
      {/snippet}
    </FormField>

    <FormField
      label="Client secret"
      hint="Only for script or web apps, leave empty otherwise."
      error={error?.field === "clientSecret" ? error.message : undefined}
    >
      {#snippet children({ id, describedBy, invalid })}
        <input
          {id}
          class="field"
          aria-describedby={describedBy}
          aria-invalid={invalid}
          autocapitalize="off"
          autocomplete="off"
          bind:value={clientSecret}
          spellcheck="false"
          type="password"
        />
      {/snippet}
    </FormField>

    <div class="mt-1 flex flex-wrap items-center gap-3">
      <button class="btn btn-primary" type="submit">Save and continue</button>
      {#if isChanging}
        <button
          class="btn btn-secondary"
          onclick={() => (isChanging = false)}
          type="button"
        >
          Cancel
        </button>
      {/if}
    </div>

    <p class="text-sm text-ink-2">
      Stored in this browser only. It travels over HTTPS to this site's server so
      it can talk to Reddit for you, and is never saved there.
      {#if !isEmbedded}
        Reddit may need to approve your app first. No app?
        <a class="link" href="/#no-key">Send posts without a key</a>.
      {/if}
    </p>
  </form>
{/if}

<script lang="ts">
  import { account, errorMessage } from "../../lib/account.svelte";
  import { readStoredDefaults } from "../../lib/savedOptions";
  import RecoveryCodes from "./RecoveryCodes.svelte";

  type View = "start" | "create" | "codes" | "recover";

  let view = $state<View>("start");
  let error = $state("");
  let isBusy = $state(false);
  let historyEnabled = $state(true);
  let recoveryCode = $state("");
  let codes = $state<string[]>([]);
  let turnstileToken = $state<string | null>(null);

  const show = (next: View) => {
    view = next;
    error = "";
  };

  const run = async (task: () => Promise<void>) => {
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

  const signIn = () =>
    run(async () => {
      if (await account.signIn()) {
        account.closeSheet();
      }
    });

  const create = () =>
    run(async () => {
      const result = await account.createAccount({
        historyEnabled,
        settings: readStoredDefaults(),
        turnstileToken,
      });
      if (result) {
        codes = result;
        show("codes");
      }
    });

  const recover = (event: SubmitEvent) => {
    event.preventDefault();
    return run(async () => {
      await account.recover(recoveryCode);
      account.closeSheet();
      location.assign("/account");
    });
  };

  // Cloudflare Turnstile, only when the server has a site key for it.
  interface Turnstile {
    render(el: HTMLElement, options: Record<string, unknown>): string;
  }
  const turnstile = (el: HTMLElement) => {
    const sitekey = account.turnstileSiteKey;
    if (!sitekey) {
      return;
    }
    const draw = () =>
      (window as unknown as { turnstile: Turnstile }).turnstile.render(el, {
        sitekey,
        theme: "light",
        callback: (token: string) => (turnstileToken = token),
        "expired-callback": () => (turnstileToken = null),
      });
    if ("turnstile" in window) {
      draw();
      return;
    }
    const script = document.createElement("script");
    script.src = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
    script.async = true;
    script.onload = draw;
    document.head.append(script);
  };
</script>

<dialog
  {@attach (dialog) => dialog.showModal()}
  class="m-auto w-[calc(100%-2rem)] max-w-md border border-ink bg-white p-0 backdrop:bg-ink/40"
  aria-label="Sign in to threadshot.app"
  onclose={account.closeSheet}
>
  <div class="flex flex-col gap-4 p-5">
    {#if view === "start"}
      <div class="flex flex-col gap-1.5">
        <h2 class="heading text-2xl">Sign in</h2>
        <p class="text-sm text-ink-2">
          Keep your default settings on every device. Accounts use passkeys:
          Face ID, Touch ID, Windows Hello, your phone, or a security key such as
          a YubiKey. No email or password.
        </p>
      </div>
      <button class="btn btn-primary" disabled={isBusy} onclick={signIn} type="button">
        Sign in with a passkey
      </button>
      <button class="btn btn-secondary" disabled={isBusy} onclick={() => show("create")} type="button">
        Create an account
      </button>
      <button
        class="self-start text-sm font-semibold text-ink-2 underline hover:text-ink"
        onclick={() => show("recover")}
        type="button"
      >
        Lost your passkeys? Use a recovery code
      </button>
    {:else if view === "create"}
      <div class="flex flex-col gap-1.5">
        <h2 class="heading text-2xl">Create an account</h2>
        <p class="text-sm text-ink-2">
          Your browser will ask to save a passkey for threadshot.app. You can add
          more later, such as a security key or another device.
        </p>
      </div>
      <label class="flex cursor-pointer items-start gap-3 text-sm">
        <input class="mt-0.5 size-4 accent-accent" type="checkbox" bind:checked={historyEnabled} />
        <span>
          <span class="font-semibold">Keep a history of my exports.</span>
          <span class="text-ink-2">
            Only the post's link, title and time. Never the image itself. You can
            change this later.
          </span>
        </span>
      </label>
      {#if account.turnstileSiteKey}
        <div {@attach turnstile}></div>
      {/if}
      <button
        class="btn btn-primary"
        disabled={isBusy || (account.turnstileSiteKey !== null && !turnstileToken)}
        onclick={create}
        type="button"
      >
        Create passkey
      </button>
      <button class="btn btn-secondary" onclick={() => show("start")} type="button">Back</button>
    {:else if view === "codes"}
      <div class="flex flex-col gap-1.5">
        <h2 class="heading text-2xl">Save your recovery codes</h2>
        <p class="text-sm text-ink-2">
          If you lose every passkey, one of these signs you in once so you can add
          a new one. Each works once. They won't be shown again.
        </p>
      </div>
      <RecoveryCodes {codes} />
      <button class="btn btn-primary" onclick={account.closeSheet} type="button">
        I've saved them
      </button>
    {:else}
      <form class="flex flex-col gap-4" onsubmit={recover}>
        <div class="flex flex-col gap-1.5">
          <h2 class="heading text-2xl">Use a recovery code</h2>
          <p class="text-sm text-ink-2">
            The code signs you in once. Then add a new passkey from your account page.
          </p>
        </div>
        <input
          class="field font-mono uppercase"
          autocomplete="one-time-code"
          aria-label="Recovery code"
          placeholder="ABCDE-23456"
          required
          bind:value={recoveryCode}
        />
        <button class="btn btn-primary" disabled={isBusy} type="submit">Sign in</button>
        <button class="btn btn-secondary" onclick={() => show("start")} type="button">Back</button>
      </form>
    {/if}
    {#if error}
      <p class="text-sm font-semibold text-accent" role="alert">{error}</p>
    {/if}
    {#if view !== "codes"}
      <button
        class="self-center text-sm text-ink-2 hover:text-ink"
        onclick={account.closeSheet}
        type="button"
      >
        Close
      </button>
    {/if}
  </div>
</dialog>

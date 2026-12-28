<script lang="ts" module>
  // Cloudflare Turnstile, only when the server has a site key for it.
  interface Turnstile {
    render(el: HTMLElement, options: Record<string, unknown>): string;
    reset(id: string): void;
    remove(id: string): void;
  }

  declare global {
    interface Window {
      turnstile?: Turnstile;
    }
  }

  // One script load shared by every mount; a failed load can be retried.
  let turnstileLoad: Promise<Turnstile> | null = null;
  const loadTurnstile = () => {
    turnstileLoad ??= new Promise<Turnstile>((resolve, reject) => {
      if (window.turnstile) {
        resolve(window.turnstile);
        return;
      }
      const script = document.createElement("script");
      script.src = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
      script.async = true;
      script.onload = () => (window.turnstile ? resolve(window.turnstile) : reject(new Error("Turnstile")));
      script.onerror = () => {
        script.remove();
        reject(new Error("Turnstile"));
      };
      document.head.append(script);
    }).catch((problem: unknown) => {
      turnstileLoad = null;
      throw problem;
    });
    return turnstileLoad;
  };
</script>

<script lang="ts">
  import Close from "phosphor-svelte/lib/X";

  import { account, errorMessage } from "../../lib/account.svelte";
  import { readStoredDefaults } from "../../lib/savedOptions";
  import Spinner from "../ui/Spinner.svelte";
  import Switch from "../ui/Switch.svelte";
  import RecoveryCodes from "./RecoveryCodes.svelte";

  type View = "start" | "create" | "codes" | "recover";

  const TITLES: Record<View, string> = {
    start: "Sign in",
    create: "Create an account",
    codes: "Save your recovery codes",
    recover: "Use a recovery code",
  };

  let view = $state<View>("start");
  let error = $state("");
  let isBusy = $state(false);
  let historyEnabled = $state(true);
  let recoveryCode = $state("");
  let codes = $state<string[]>([]);
  let turnstileToken = $state<string | null>(null);
  let turnstileWidget: string | null = null;
  let turnstileFailed = $state(false);
  let turnstileAttempt = $state(0);

  const retryTurnstile = () => {
    turnstileFailed = false;
    turnstileToken = null;
    turnstileAttempt += 1;
  };

  const show = (next: View) => {
    view = next;
    error = "";
    if (next === "create") {
      turnstileFailed = false;
      turnstileToken = null;
      turnstileAttempt += 1;
    }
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

  // The home page has a signed-in version, so it reloads into that.
  const finish = () => {
    account.closeSheet();
    if (location.pathname === "/") {
      location.reload();
    }
  };

  const signIn = () =>
    run(async () => {
      if (await account.signIn()) {
        finish();
      }
    });

  // A Turnstile token works once, so every attempt gets a fresh one.
  const resetTurnstile = () => {
    turnstileToken = null;
    if (turnstileWidget !== null) {
      window.turnstile?.reset(turnstileWidget);
    }
  };

  const create = () =>
    run(async () => {
      try {
        const result = await account.createAccount({
          historyEnabled,
          settings: readStoredDefaults(),
          turnstileToken,
        });
        if (result) {
          codes = result;
          show("codes");
        }
      } finally {
        resetTurnstile();
      }
    });

  // The recovery codes are shown once, so Escape can't dismiss them.
  const onCancel = (event: Event) => {
    if (view === "codes") {
      event.preventDefault();
    }
  };

  const onClose = () => (view === "codes" ? finish() : account.closeSheet());

  const recover = (event: SubmitEvent) => {
    event.preventDefault();
    return run(async () => {
      await account.recover(recoveryCode);
      account.closeSheet();
      location.assign("/account");
    });
  };

  const turnstile = (el: HTMLElement) => {
    const sitekey = account.turnstileSiteKey;
    if (!sitekey) {
      return;
    }
    let isGone = false;
    loadTurnstile()
      .then((api) => {
        if (!isGone) {
          turnstileWidget = api.render(el, {
            sitekey,
            theme: "light",
            callback: (token: string) => (turnstileToken = token),
            "expired-callback": () => (turnstileToken = null),
            "error-callback": () => {
              turnstileToken = null;
              turnstileFailed = true;
              return true;
            },
          });
        }
      })
      .catch(() => {
        if (!isGone) {
          turnstileFailed = true;
        }
      });
    return () => {
      isGone = true;
      if (turnstileWidget !== null) {
        window.turnstile?.remove(turnstileWidget);
      }
      turnstileWidget = null;
    };
  };
</script>

<dialog
  {@attach (dialog) => dialog.showModal()}
  class="panel m-auto w-[calc(100%-2rem)] max-w-md overscroll-contain p-0 backdrop:bg-black/60"
  aria-labelledby="sign-in-title"
  oncancel={onCancel}
  onclose={onClose}
>
  <div class="flex flex-col gap-5 p-5 sm:p-6">
    <div class="flex items-center justify-between gap-3">
      <h2 id="sign-in-title" class="heading text-xl">{TITLES[view]}</h2>
      {#if view !== "codes"}
        <button class="btn-icon -my-2 -mr-2" aria-label="Close" onclick={account.closeSheet} type="button">
          <Close size={22} aria-hidden="true" />
        </button>
      {/if}
    </div>
    {#if view === "start"}
      <div class="-mt-2 flex flex-col gap-2 text-ink-2">
        {#if account.sheetReason}
          <p class="font-semibold text-ink">{account.sheetReason}</p>
        {/if}
        <p>
          Accounts use passkeys: Face ID, Touch ID, Windows Hello, your phone, or a
          security key. No email or password. Your default settings follow you to
          every device.
        </p>
      </div>
      <div class="flex flex-col gap-3">
        <button class="btn btn-primary" disabled={isBusy} onclick={signIn} type="button">
          {#if isBusy}
            <Spinner />
            Waiting for your passkey…
          {:else}
            Sign in with a passkey
          {/if}
        </button>
        <button class="btn btn-secondary" disabled={isBusy} onclick={() => show("create")} type="button">
          Create an account
        </button>
      </div>
      <button class="btn-text -my-2 self-start" onclick={() => show("recover")} type="button">
        Lost your passkeys? Use a recovery code
      </button>
    {:else if view === "create"}
      <p class="-mt-2 text-ink-2">
        Your browser will ask to save a passkey for threadshot.app. You can add
        more later, such as a security key or another device.
      </p>
      <div class="border-y border-line py-4">
        <Switch
          label="Keep my history"
          description="Each post's link, title and time, with a small thumbnail of the image only you can see. You can turn either off later."
          bind:checked={historyEnabled}
        />
      </div>
      {#if account.turnstileSiteKey}
        {#key turnstileAttempt}
          <div {@attach turnstile}></div>
        {/key}
        {#if turnstileFailed}
          <div class="-my-2 flex flex-col items-start gap-1" role="alert">
            <p class="text-ink-2">
              The security check couldn't load. Check that nothing is blocking
              challenges.cloudflare.com, then try again.
            </p>
            <button class="btn-text" onclick={retryTurnstile} type="button">Try again</button>
          </div>
        {/if}
      {/if}
      <p class="text-sm text-ink-2">
        By creating an account, you confirm you're 13 or older and agree to the
        <a class="link" href="/terms" target="_blank">Terms</a>.
      </p>
      <button
        class="btn btn-primary"
        disabled={isBusy || (account.turnstileSiteKey !== null && !turnstileToken)}
        onclick={create}
        type="button"
      >
        {#if isBusy}
          <Spinner />
          Creating passkey…
        {:else}
          Create passkey
        {/if}
      </button>
      <button class="btn-text -my-2 self-start" onclick={() => show("start")} type="button">Back</button>
    {:else if view === "codes"}
      <p class="-mt-2 text-ink-2">
        If you lose every passkey, one of these signs you in once so you can add
        a new one. Each works once. They won't be shown again.
      </p>
      <RecoveryCodes {codes} />
      <button class="btn btn-primary" onclick={finish} type="button">
        I've saved them
      </button>
    {:else}
      <form class="flex flex-col gap-5" onsubmit={recover}>
        <p class="-mt-2 text-ink-2">
          The code signs you in once. Then add a new passkey from your account page.
        </p>
        <input
          class="field font-mono uppercase"
          name="recovery-code"
          autocomplete="one-time-code"
          autocapitalize="characters"
          spellcheck="false"
          aria-label="Recovery code"
          placeholder="ABCDE-23456"
          required
          bind:value={recoveryCode}
        />
        <button class="btn btn-primary" disabled={isBusy} type="submit">
          {#if isBusy}
            <Spinner />
            Signing in…
          {:else}
            Sign in
          {/if}
        </button>
        <button class="btn-text -my-2 self-start" onclick={() => show("start")} type="button">Back</button>
      </form>
    {/if}
    {#if error}
      <p class="border-t border-line pt-4 font-semibold text-accent" role="alert">{error}</p>
    {/if}
  </div>
</dialog>

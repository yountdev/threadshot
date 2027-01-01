<script lang="ts">
  import ClockCounterClockwise from "./icons/ClockCounterClockwise.svelte";
  import GearSix from "./icons/GearSix.svelte";
  import List from "./icons/List.svelte";
  import SignIn from "./icons/SignIn.svelte";
  import Close from "./icons/Close.svelte";
  import { onMount } from "svelte";

  import { account } from "../lib/account.svelte";

  let isMenuOpen = $state(false);
  let menuButton = $state<HTMLButtonElement>();
  let path = $state("");
  let sheetAttempt = $state(0);

  onMount(() => {
    path = location.pathname;
    account.load();
  });

  const current = (href: string) => (path === href ? "page" : undefined);

  // The phone menu closes on a tap outside the header or on Escape.
  const dismiss = (node: HTMLElement) => {
    const header = node.closest("header") ?? node;
    const onPointer = (event: PointerEvent) => {
      if (!header.contains(event.target as Node)) {
        isMenuOpen = false;
      }
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape" && isMenuOpen) {
        isMenuOpen = false;
        menuButton?.focus();
      }
    };
    document.addEventListener("pointerdown", onPointer);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onPointer);
      document.removeEventListener("keydown", onKey);
    };
  };

  const signIn = () => {
    isMenuOpen = false;
    account.openSheet();
  };

  $effect(() => {
    if (!account.isAvailable || !account.user) {
      isMenuOpen = false;
    }
  });
</script>

{#snippet links(className: string, withIcons: boolean)}
  {#if account.isAvailable && account.user}
    <a class={className} aria-current={current("/history")} href="/history">
      {#if withIcons}<ClockCounterClockwise class="shrink-0" size={22} aria-hidden="true" />{/if}
      History
    </a>
    <a class={className} aria-current={current("/account")} href="/account">
      {#if withIcons}<GearSix class="shrink-0" size={22} aria-hidden="true" />{/if}
      Settings
    </a>
  {/if}
{/snippet}

<nav class="flex items-center gap-1 self-stretch sm:gap-2" aria-label="Site" {@attach dismiss}>
  <div class="flex items-stretch gap-1 self-stretch max-sm:hidden">
    {@render links("nav-link", false)}
  </div>
  {#if account.isAvailable && !account.user}
    <button class="btn btn-secondary btn-sm whitespace-nowrap sm:ml-2" onclick={signIn} type="button">
      <SignIn class="shrink-0 max-sm:hidden" size={18} aria-hidden="true" />
      Sign in
    </button>
  {/if}
  {#if account.isAvailable && account.user}
    <button
      bind:this={menuButton}
      class="btn-icon -mr-2.5 sm:hidden"
      aria-controls="site-menu"
      aria-expanded={isMenuOpen}
      aria-label={isMenuOpen ? "Close menu" : "Menu"}
      onclick={() => (isMenuOpen = !isMenuOpen)}
      type="button"
    >
      {#if isMenuOpen}
        <Close size={26} aria-hidden="true" />
      {:else}
        <List size={26} aria-hidden="true" />
      {/if}
    </button>
    {#if isMenuOpen}
      <div id="site-menu" class="absolute inset-x-0 top-full z-30 flex flex-col border-b-2 border-ink bg-white py-2 sm:hidden">
        {@render links("menu-link", true)}
      </div>
    {/if}
  {/if}
</nav>

{#if account.isSheetOpen}
  {#key sheetAttempt}
    {#await import("./account/SignInSheet.svelte") then { default: SignInSheet }}
      <SignInSheet />
    {:catch}
      <dialog
        {@attach (dialog) => dialog.showModal()}
        class="panel m-auto w-[calc(100%-2rem)] max-w-md overscroll-contain p-0 backdrop:bg-black/60"
        aria-labelledby="sign-in-error-title"
        oncancel={(event) => {
          event.preventDefault();
          account.closeSheet();
        }}
        onclose={account.closeSheet}
      >
        <div class="flex flex-col gap-5 p-5 sm:p-6">
          <div class="flex items-center justify-between gap-3">
            <h2 id="sign-in-error-title" class="heading text-xl">Sign in</h2>
            <button class="btn-icon -my-2 -mr-2" aria-label="Close" onclick={account.closeSheet} type="button">
              <Close size={22} aria-hidden="true" />
            </button>
          </div>
          <p class="-mt-2 text-ink-2">
            Couldn't load the sign-in dialog. Check your connection and try again.
          </p>
          <div class="flex flex-wrap gap-3">
            <button class="btn btn-primary" onclick={() => (sheetAttempt += 1)} type="button">
              Try again
            </button>
            <button class="btn btn-secondary" onclick={account.closeSheet} type="button">
              Close
            </button>
          </div>
        </div>
      </dialog>
    {/await}
  {/key}
{/if}

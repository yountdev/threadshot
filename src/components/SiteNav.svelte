<script lang="ts">
  import ChatCircleText from "phosphor-svelte/lib/ChatCircleText";
  import ClockCounterClockwise from "phosphor-svelte/lib/ClockCounterClockwise";
  import GearSix from "phosphor-svelte/lib/GearSix";
  import List from "phosphor-svelte/lib/List";
  import SignIn from "phosphor-svelte/lib/SignIn";
  import Close from "phosphor-svelte/lib/X";
  import { onMount } from "svelte";

  import { account } from "../lib/account.svelte";
  import SignInSheet from "./account/SignInSheet.svelte";

  let { issueUrl }: { issueUrl: string } = $props();

  let isMenuOpen = $state(false);
  let menuButton = $state<HTMLButtonElement>();
  let path = $state("");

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
</script>

{#snippet links(className: string, withIcons: boolean)}
  {#if account.isAvailable && account.user}
    <a class={className} aria-current={current("/history")} href="/history">
      {#if withIcons}<ClockCounterClockwise class="shrink-0" size={22} weight="bold" aria-hidden="true" />{/if}
      History
    </a>
    <a class={className} aria-current={current("/account")} href="/account">
      {#if withIcons}<GearSix class="shrink-0" size={22} weight="bold" aria-hidden="true" />{/if}
      Settings
    </a>
  {/if}
  <a class={className} href={issueUrl} rel="noopener" title="Suggestions or issues">
    {#if withIcons}<ChatCircleText class="shrink-0" size={22} weight="bold" aria-hidden="true" />{/if}
    Feedback
  </a>
{/snippet}

<nav class="flex items-center gap-1 self-stretch sm:gap-2" aria-label="Site" {@attach dismiss}>
  <div class="flex items-stretch gap-1 self-stretch max-sm:hidden">
    {@render links("nav-link", false)}
  </div>
  {#if account.isAvailable && !account.user}
    <button class="btn btn-secondary btn-sm whitespace-nowrap sm:ml-2" onclick={signIn} type="button">
      <SignIn class="shrink-0 max-sm:hidden" size={18} weight="bold" aria-hidden="true" />
      Sign in
    </button>
  {/if}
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
</nav>

{#if account.isSheetOpen}
  <SignInSheet />
{/if}

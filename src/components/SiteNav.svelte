<script lang="ts">
  import ChatCircleText from "phosphor-svelte/lib/ChatCircleText";
  import ClockCounterClockwise from "phosphor-svelte/lib/ClockCounterClockwise";
  import List from "phosphor-svelte/lib/List";
  import SignIn from "phosphor-svelte/lib/SignIn";
  import UserCircle from "phosphor-svelte/lib/UserCircle";
  import Close from "phosphor-svelte/lib/X";
  import { onMount } from "svelte";

  import { account } from "../lib/account.svelte";
  import SignInSheet from "./account/SignInSheet.svelte";

  interface Props {
    issueUrl: string;
    repoUrl: string;
    repoName: string;
    repoIcon: string;
  }

  let { issueUrl, repoUrl, repoName, repoIcon }: Props = $props();

  let isMenuOpen = $state(false);
  let path = $state("");

  onMount(() => {
    path = location.pathname;
    account.load();
  });

  const current = (href: string) => (path === href ? "page" : undefined);

  // The phone menu closes on a tap outside it or on Escape.
  const dismiss = (node: HTMLElement) => {
    const onPointer = (event: PointerEvent) => {
      if (!node.contains(event.target as Node)) {
        isMenuOpen = false;
      }
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        isMenuOpen = false;
      }
    };
    document.addEventListener("pointerdown", onPointer);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onPointer);
      document.removeEventListener("keydown", onKey);
    };
  };
</script>

<nav class="-mr-2.5 flex items-center gap-1" aria-label="Site">
  {#if account.isAvailable}
    {#if account.user}
      <a class="nav-link max-sm:hidden" aria-current={current("/history")} href="/history">
        <ClockCounterClockwise class="nav-icon" size={18} weight="bold" aria-hidden="true" />
        History
      </a>
      <a class="nav-link" aria-current={current("/account")} href="/account">
        <UserCircle class="nav-icon" size={18} weight="bold" aria-hidden="true" />
        Account
      </a>
    {:else}
      <button class="nav-link cursor-pointer" onclick={() => account.openSheet()} type="button">
        <SignIn class="nav-icon" size={18} weight="bold" aria-hidden="true" />
        Sign in
      </button>
    {/if}
  {/if}
  <a class="nav-link max-sm:hidden" href={issueUrl} rel="noopener" title="Suggestions or issues">
    <ChatCircleText class="nav-icon" size={18} weight="bold" aria-hidden="true" />
    Feedback
  </a>
  <a class="nav-link max-sm:hidden" aria-label={`threadshot.app on ${repoName}`} href={repoUrl} rel="noopener">
    <svg class="size-6" viewBox="0 0 256 256" aria-hidden="true">
      <path fill="currentColor" d={repoIcon} />
    </svg>
  </a>

  <div class="relative sm:hidden" {@attach dismiss}>
    <button
      class="btn-icon"
      aria-controls="site-menu"
      aria-expanded={isMenuOpen}
      aria-label={isMenuOpen ? "Close menu" : "Menu"}
      onclick={() => (isMenuOpen = !isMenuOpen)}
      type="button"
    >
      {#if isMenuOpen}
        <Close size={24} aria-hidden="true" />
      {:else}
        <List size={24} aria-hidden="true" />
      {/if}
    </button>
    {#if isMenuOpen}
      <ul id="site-menu" class="panel absolute top-full right-0 z-20 mt-1.5 flex w-56 flex-col py-1.5">
        {#if account.user}
          <li>
            <a class="menu-link" aria-current={current("/history")} href="/history">
              <ClockCounterClockwise size={20} weight="bold" aria-hidden="true" />
              History
            </a>
          </li>
        {/if}
        <li>
          <a class="menu-link" href={issueUrl} rel="noopener">
            <ChatCircleText size={20} weight="bold" aria-hidden="true" />
            Feedback
          </a>
        </li>
        <li>
          <a class="menu-link" href={repoUrl} rel="noopener">
            <svg class="size-5" viewBox="0 0 256 256" aria-hidden="true">
              <path fill="currentColor" d={repoIcon} />
            </svg>
            Source on {repoName}
          </a>
        </li>
      </ul>
    {/if}
  </div>
</nav>

{#if account.isSheetOpen}
  <SignInSheet />
{/if}

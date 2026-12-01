<script lang="ts">
  import { onMount } from "svelte";

  import { account } from "../../lib/account.svelte";
  import SignInSheet from "./SignInSheet.svelte";

  onMount(() => {
    account.load();
  });
</script>

{#if account.isAvailable}
  {#if account.user}
    <a class="nav-link max-sm:hidden" href="/history">History</a>
    <a class="nav-link" href="/account">Account</a>
  {:else}
    <button class="nav-link cursor-pointer" onclick={account.openSheet} type="button">
      Sign in
    </button>
  {/if}
{/if}
{#if account.isSheetOpen}
  <SignInSheet />
{/if}

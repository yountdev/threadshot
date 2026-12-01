<script lang="ts">
  import { account } from "../../lib/account.svelte";

  interface Props {
    page: "history" | "account";
  }

  let { page }: Props = $props();
</script>

<header class="flex flex-col gap-6">
  <h1 class="heading text-4xl leading-[1.02] sm:text-5xl">Your account</h1>
  {#if account.user}
    <nav class="flex gap-6 border-b border-line" aria-label="Account">
      <a class="options-tab flex items-center" aria-current={page === "history" ? "page" : undefined} href="/history">
        Export history
      </a>
      <a class="options-tab flex items-center" aria-current={page === "account" ? "page" : undefined} href="/account">
        Settings
      </a>
    </nav>
  {/if}
</header>

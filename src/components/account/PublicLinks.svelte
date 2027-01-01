<script lang="ts">
  import { expiresIn } from "../../lib/expiry";
  import { onMount } from "svelte";

  import { account, errorMessage, type PublicLink } from "../../lib/account.svelte";
  import { focusOnMount, restoreFocus } from "../../lib/focus";
  import Spinner from "../ui/Spinner.svelte";

  let links = $state<PublicLink[]>([]);
  let isLoading = $state(true);
  let isAvailable = $state(true);
  let isBusy = $state(false);
  let isConfirmingAll = $state(false);
  let error = $state("");
  let deleteAllButton = $state<HTMLButtonElement>();
  let heading = $state<HTMLHeadingElement>();

  const live = $derived(links.filter((link) => link.expiresAt > Date.now()));

  onMount(async () => {
    try {
      const result = await account.listShares();
      links = result.shares;
      isAvailable = result.available;
    } catch (problem) {
      error = errorMessage(problem);
    } finally {
      isLoading = false;
    }
  });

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

  const remove = (id: string) =>
    run(async () => {
      const index = live.findIndex((link) => link.id === id);
      const neighborId = (live[index + 1] ?? live[index - 1])?.id ?? null;
      await account.deleteShare(id);
      links = links.filter((link) => link.id !== id);
      void restoreFocus([
        () =>
          neighborId
            ? document.querySelector<HTMLElement>(`[data-link-delete="${CSS.escape(neighborId)}"]`)
            : null,
        () => deleteAllButton,
        () => heading,
      ]);
    });

  const removeAll = () =>
    run(async () => {
      await account.deleteAllShares();
      links = [];
      isConfirmingAll = false;
      void restoreFocus([() => heading]);
    });

  const cancelAll = () => {
    isConfirmingAll = false;
    void restoreFocus([() => deleteAllButton]);
  };
</script>

<section class="flex scroll-mt-16 flex-col gap-3 lg:scroll-mt-8" id="links">
  <h2 bind:this={heading} tabindex="-1" class="heading text-2xl focus:outline-none">Public links</h2>
  <p class="text-ink-2">Anyone with a link can see its image. Links stop working after 30 days.</p>
  {#if isLoading}
    <p class="flex items-center gap-3 text-ink-2" role="status"><Spinner />Loading…</p>
  {:else if !isAvailable}
    <p class="text-ink-2">Public links aren't available on this version of the site.</p>
  {:else}
    <div class="panel">
      {#each live as link (link.id)}
        <div class="setting-row flex-wrap items-center">
          <div class="flex min-w-0 flex-1 basis-56 flex-col gap-1">
            <span class="font-semibold break-words">{link.title}</span>
            <span class="text-sm text-ink-2">
              <a class="link break-all" href="/s/{link.id}">{location.host}/s/{link.id}</a>
              · {link.status === "held" ? "Under review" : expiresIn(link.expiresAt)}
            </span>
          </div>
          <button
            class="btn btn-secondary btn-sm"
            aria-label="Delete link for {link.title}"
            data-link-delete={link.id}
            disabled={isBusy}
            onclick={() => remove(link.id)}
            type="button"
          >
            Delete
          </button>
        </div>
      {:else}
        <p class="setting-row text-ink-2">You have no public links. Use Get a link in the editor to make one.</p>
      {/each}
      {#if live.length > 0}
        <div class="setting-row flex-wrap items-center">
          {#if isConfirmingAll}
            <span class="font-semibold" id="delete-links-warning">Delete all {live.length} links? They stop working right away.</span>
            <div class="flex flex-wrap gap-2">
              <button
                class="btn btn-primary btn-sm"
                aria-describedby="delete-links-warning"
                disabled={isBusy}
                onclick={removeAll}
                type="button"
              >
                Yes, delete all links
              </button>
              <button
                class="btn btn-secondary btn-sm"
                aria-describedby="delete-links-warning"
                onclick={cancelAll}
                type="button"
                use:focusOnMount
              >
                Keep my links
              </button>
            </div>
          {:else}
            <button
              bind:this={deleteAllButton}
              class="btn btn-secondary btn-sm"
              disabled={isBusy}
              onclick={() => (isConfirmingAll = true)}
              type="button"
            >
              Delete all links
            </button>
          {/if}
        </div>
      {/if}
    </div>
  {/if}
  {#if error}
    <p class="font-medium text-accent" role="alert">{error}</p>
  {/if}
</section>

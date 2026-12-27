<script lang="ts">
  import Check from "phosphor-svelte/lib/Check";
  import Copy from "phosphor-svelte/lib/Copy";
  import Export from "phosphor-svelte/lib/Export";

  import { account, errorMessage } from "../../lib/account.svelte";
  import { createAnnouncer } from "../../lib/announcer.svelte";
  import { editor } from "../../lib/editor.svelte";
  import { expiresIn } from "../../lib/expiry";
  import { modalDialog, restoreFocus } from "../../lib/focus";
  import LiveRegion from "../ui/LiveRegion.svelte";

  const announcer = createAnnouncer();

  let copyState = $state<"idle" | "copied" | "failed">("idle");
  let isConfirmingDelete = $state(false);
  let isDeleting = $state(false);
  let error = $state("");
  let timer: ReturnType<typeof setTimeout> | undefined;
  let dialogEl = $state<HTMLDialogElement>();
  let deleteTrigger = $state<HTMLButtonElement>();
  let keepButton = $state<HTMLButtonElement>();

  const link = $derived(editor.shareLink);
  const canShare = typeof navigator !== "undefined" && typeof navigator.share === "function";
  const expires = $derived(link ? expiresIn(link.expiresAt) : "");

  const copy = async () => {
    if (!link) {
      return;
    }
    clearTimeout(timer);
    try {
      await navigator.clipboard.writeText(link.url);
      copyState = "copied";
      announcer.announce("Copied");
    } catch {
      copyState = "failed";
      announcer.announce("Couldn't copy. Select the link instead.");
    }
    timer = setTimeout(() => (copyState = "idle"), 2500);
  };

  const share = async () => {
    if (!link) {
      return;
    }
    try {
      await navigator.share({ url: link.url });
    } catch {
      // Closing the share sheet is fine.
    }
  };

  const startDeleteConfirm = () => {
    isConfirmingDelete = true;
    void restoreFocus([() => keepButton]);
  };

  const cancelDeleteConfirm = () => {
    isConfirmingDelete = false;
    void restoreFocus([() => deleteTrigger]);
  };

  const remove = async () => {
    if (!link) {
      return;
    }
    isDeleting = true;
    error = "";
    try {
      await account.deleteShare(link.id);
      requestClose();
    } catch (problem) {
      error = errorMessage(problem);
    } finally {
      isDeleting = false;
    }
  };

  const close = () => {
    clearTimeout(timer);
    copyState = "idle";
    isConfirmingDelete = false;
    error = "";
    announcer.clear();
    editor.closeShareLink();
  };

  const requestClose = () => {
    if (dialogEl?.open) {
      dialogEl.close();
    } else {
      close();
    }
  };

  $effect(() => () => clearTimeout(timer));
</script>

{#if link}
  <dialog
    bind:this={dialogEl}
    {@attach modalDialog()}
    class="m-auto w-[min(32rem,calc(100vw-2rem))] max-w-none rounded-ui bg-white p-5 backdrop:bg-black/60"
    aria-labelledby="share-link-title"
    onclose={close}
  >
    <div class="flex flex-col gap-4">
      <h2 id="share-link-title" class="heading text-2xl">Your link is ready</h2>
      <div class="flex gap-2">
        <label class="sr-only" for="share-link-url">Link</label>
        <input
          id="share-link-url"
          class="field min-w-0 flex-1 px-3 font-mono text-sm"
          readonly
          value={link.url}
          onfocus={(event) => event.currentTarget.select()}
        />
        <button class="btn btn-primary shrink-0" onclick={copy} type="button">
          {#if copyState === "copied"}
            <Check size={20} weight="bold" aria-hidden="true" />
            Copied
          {:else}
            <Copy size={20} weight="bold" aria-hidden="true" />
            Copy
          {/if}
        </button>
      </div>
      <p class="text-sm text-ink-2">
        {copyState === "failed" ? "Couldn't copy. Select the link instead." : ""}
      </p>
      <LiveRegion message={announcer.message} />
      <p class="text-sm leading-relaxed text-ink-2">
        Anyone with the link can see {link.parts > 1 ? `all ${link.parts} images` : "the image"} and the alt text. {expires}. You can
        delete it sooner from your history. It won't show up in search engines.
      </p>
      <div class="flex flex-wrap gap-2">
        {#if canShare}
          <button class="btn btn-secondary" onclick={share} type="button">
            <Export size={20} weight="bold" aria-hidden="true" />
            Share link
          </button>
        {/if}
        <a class="btn btn-secondary" href={link.url} target="_blank" rel="noopener">Open page</a>
        <button class="btn btn-secondary" onclick={requestClose} type="button">Done</button>
      </div>
      <div class="border-t border-line pt-3">
        {#if isConfirmingDelete}
          <p class="text-sm">Delete this link? The page stops working right away.</p>
          <div class="mt-2 flex gap-2">
            <button class="btn btn-primary btn-sm" disabled={isDeleting} onclick={remove} type="button">
              Delete link
            </button>
            <button
              bind:this={keepButton}
              class="btn btn-secondary btn-sm"
              onclick={cancelDeleteConfirm}
              type="button"
            >
              Keep it
            </button>
          </div>
        {:else}
          <button bind:this={deleteTrigger} class="btn-text" onclick={startDeleteConfirm} type="button">
            Delete this link
          </button>
        {/if}
        {#if error}
          <p class="mt-2 text-sm text-accent" role="alert">{error}</p>
        {/if}
      </div>
    </div>
  </dialog>
{/if}

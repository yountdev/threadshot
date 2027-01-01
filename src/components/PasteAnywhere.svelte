<script lang="ts">
  import LinkSimple from "./icons/LinkSimple.svelte";
  import { onMount, tick } from "svelte";

  import { modalDialog } from "../lib/focus";
  import type { LinkTarget } from "../lib/links";
  import { carriesText, pasteActionFor, platformName, textOfDrop } from "../lib/pasteAnywhere";
  import Spinner from "./ui/Spinner.svelte";

  const TEXT_INPUTS = new Set(["", "text", "search", "url", "email", "tel", "password", "number"]);
  const NOTICE_MS = 4000;
  // Browsers repeat dragover at least every ~350 ms, even with the pointer still.
  const DRAG_IDLE_MS = 1500;

  let isDragging = $state(false);
  let notice = $state<{ text: string; isBusy?: boolean } | null>(null);
  let pending = $state<LinkTarget | null>(null);
  // The pending link is one no site claims, to try as a Mastodon post.
  let isMastodonTry = $state(false);
  let isReplacing = $state(false);
  let openButton = $state<HTMLButtonElement>();
  let confirmDialog = $state<HTMLDialogElement>();

  let isInternalDrag = false;
  let wasPasteSeen = true;
  let noticeTimer: ReturnType<typeof setTimeout> | undefined;
  let dragTimer: ReturnType<typeof setTimeout> | undefined;

  const isTextEntry = (node: EventTarget | null) => {
    if (node instanceof HTMLTextAreaElement) {
      return true;
    }
    if (node instanceof HTMLInputElement) {
      return TEXT_INPUTS.has(node.type);
    }
    return node instanceof HTMLElement && node.isContentEditable;
  };

  // A modal (sign-in, crop, export) owns the page while it is open.
  const isModalOpen = () => document.querySelector("dialog:modal") !== null;

  const say = (text: string, isBusy = false) => {
    clearTimeout(noticeTimer);
    notice = { text, isBusy };
    if (!isBusy) {
      noticeTimer = setTimeout(() => (notice = null), NOTICE_MS);
    }
  };

  const open = (target: LinkTarget) => {
    if (confirmDialog?.open) {
      confirmDialog.close();
    }
    pending = null;
    say(`Opening the ${platformName(target)}…`, true);
    location.href = target.path;
  };

  const handle = (text: string) => {
    const action = pasteActionFor(text, location);
    if (!action) {
      return false;
    }
    if (action.kind === "confirm" || action.kind === "try-mastodon") {
      clearTimeout(noticeTimer);
      notice = null;
      pending = action.target;
      isMastodonTry = action.kind === "try-mastodon";
      isReplacing = action.kind === "confirm" && action.isReplacing;
      tick().then(() => openButton?.focus());
    } else if (action.kind === "same") {
      say("That post is already open.");
    } else {
      say("That isn't a link to a post on X, Reddit, Hacker News, Bluesky or Mastodon.");
    }
    return true;
  };

  const cancel = () => {
    if (confirmDialog?.open) {
      confirmDialog.close();
    } else {
      pending = null;
    }
  };

  const onDialogClose = () => {
    pending = null;
    isMastodonTry = false;
    isReplacing = false;
  };

  const onPaste = (event: ClipboardEvent) => {
    wasPasteSeen = true;
    if (event.defaultPrevented || isTextEntry(event.target) || isModalOpen()) {
      return;
    }
    const text = event.clipboardData?.getData("text") ?? "";
    if (text.trim()) {
      event.preventDefault();
      handle(text);
    }
  };

  const endDrag = () => {
    clearTimeout(dragTimer);
    isDragging = false;
  };

  const onDragEnter = (event: DragEvent) => {
    if (isInternalDrag || isModalOpen() || !carriesText(event.dataTransfer?.types ?? [])) {
      return;
    }
    event.preventDefault();
    isDragging = true;
    clearTimeout(dragTimer);
    dragTimer = setTimeout(endDrag, DRAG_IDLE_MS);
  };

  const onDragOver = (event: DragEvent) => {
    event.preventDefault();
    if (event.dataTransfer) {
      event.dataTransfer.dropEffect = "copy";
    }
    clearTimeout(dragTimer);
    dragTimer = setTimeout(endDrag, DRAG_IDLE_MS);
  };

  // The overlay covers every field, so other text still lands in the field
  // under the pointer.
  const fieldAt = (event: DragEvent, overlay: Element) =>
    document
      .elementsFromPoint(event.clientX, event.clientY)
      .find((node) => !overlay.contains(node) && isTextEntry(node));

  const insertInto = (field: HTMLInputElement | HTMLTextAreaElement, text: string) => {
    field.focus();
    try {
      field.setRangeText(text, field.selectionStart ?? 0, field.selectionEnd ?? 0, "end");
    } catch {
      field.value = text;
    }
    field.dispatchEvent(new Event("input", { bubbles: true }));
  };

  const onDrop = (event: DragEvent) => {
    event.preventDefault();
    const field = fieldAt(event, event.currentTarget as Element);
    endDrag();
    const data = event.dataTransfer;
    const text = data ? textOfDrop((type) => data.getData(type)) : "";
    const action = pasteActionFor(text, location);
    if (action?.kind === "not-a-link" && (field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement)) {
      insertInto(field, data?.getData("text/plain") || text);
    } else if (!handle(text)) {
      say("That isn't a link to a post on X, Reddit, Hacker News, Bluesky or Mastodon.");
    }
  };

  // Safari fires no paste event when nothing editable has focus, so read the
  // clipboard instead. It shows its own Paste button to confirm.
  const pasteFallback = () => {
    if (wasPasteSeen || !navigator.clipboard?.readText) {
      return;
    }
    navigator.clipboard.readText().then(handle, () => {});
  };

  const onKeydown = (event: KeyboardEvent) => {
    const isPasteKey =
      event.key.toLowerCase() === "v" && (event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey;
    if (isPasteKey && !event.defaultPrevented && !isTextEntry(event.target) && !isModalOpen()) {
      wasPasteSeen = false;
      setTimeout(pasteFallback, 150);
    }
  };

  onMount(() => {
    const controller = new AbortController();
    const { signal } = controller;
    document.addEventListener("paste", onPaste, { signal });
    document.addEventListener("keydown", onKeydown, { signal });
    window.addEventListener("dragenter", onDragEnter, { signal });
    // Links and images dragged within the page are not posts being brought in.
    document.addEventListener("dragstart", () => (isInternalDrag = true), { signal });
    document.addEventListener("dragend", () => (isInternalDrag = false), { signal });
    window.addEventListener("pagehide", () => (notice = null), { signal });
    return () => {
      controller.abort();
      clearTimeout(noticeTimer);
      clearTimeout(dragTimer);
    };
  });
</script>

{#if isDragging}
  <!-- Covers the page while a link is dragged over it, so the whole page is
       the drop target. -->
  <div
    class="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4"
    ondragover={onDragOver}
    ondragleave={(event) => {
      if (!event.relatedTarget) {
        endDrag();
      }
    }}
    ondrop={onDrop}
    role="presentation"
  >
    <div class="pointer-events-none absolute inset-3 rounded-ui border-2 border-dashed border-white"></div>
    <div class="panel pointer-events-none flex max-w-sm flex-col items-center gap-2 p-6 text-center">
      <LinkSimple size={32} aria-hidden="true" />
      <p class="heading text-2xl">Drop to open the post</p>
      <p class="text-sm text-ink-2">Any link to a post on X, Reddit, Hacker News, Bluesky or Mastodon.</p>
    </div>
  </div>
{/if}

{#if pending}
  <dialog
    bind:this={confirmDialog}
    {@attach modalDialog({ initialFocus: () => openButton })}
    class="panel m-auto w-[min(100%-2rem,28rem)] max-w-none overscroll-contain p-4 backdrop:bg-black/60 sm:p-5"
    aria-describedby="paste-confirm-detail"
    aria-labelledby="paste-confirm-title"
    onclose={onDialogClose}
  >
    <div class="flex flex-col gap-3">
      {#if isMastodonTry}
        <h2 id="paste-confirm-title" class="heading text-xl">Try it as a Mastodon post?</h2>
        <p id="paste-confirm-detail" class="text-sm text-ink-2">
          Threadshot doesn't know that site. Many Mastodon servers have their own
          domain, so it can ask that server for the post.
        </p>
      {:else if isReplacing}
        <h2 id="paste-confirm-title" class="heading text-xl">Open this {platformName(pending)} instead?</h2>
        <p id="paste-confirm-detail" class="text-sm text-ink-2">It replaces the post you're editing now.</p>
      {:else}
        <h2 id="paste-confirm-title" class="heading text-xl">Open this {platformName(pending)}?</h2>
        <p id="paste-confirm-detail" class="text-sm text-ink-2">Leave this page to open the post in the editor.</p>
      {/if}
      <div class="flex flex-wrap gap-3">
        <button class="btn btn-primary btn-sm" bind:this={openButton} onclick={() => pending && open(pending)} type="button">
          {isMastodonTry ? "Try as Mastodon" : "Open post"}
        </button>
        <button class="btn btn-secondary btn-sm" onclick={cancel} type="button">
          {isReplacing ? "Keep editing" : "Cancel"}
        </button>
      </div>
    </div>
  </dialog>
{/if}

<div class="pointer-events-none fixed inset-x-4 bottom-4 z-50 flex justify-center">
  <div class={["w-full max-w-md", pending && "hidden"]} role="status">
    {#if notice}
      <p class="panel flex items-center gap-3 p-4 font-semibold">
        {#if notice.isBusy}<Spinner />{/if}
        {notice.text}
      </p>
    {/if}
  </div>
</div>

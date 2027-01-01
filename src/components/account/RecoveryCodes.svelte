<script lang="ts">
  import { createAnnouncer } from "../../lib/announcer.svelte";
  import { downloadBlob } from "../../lib/download";
  import LiveRegion from "../ui/LiveRegion.svelte";

  let { codes }: { codes: string[] } = $props();

  const announcer = createAnnouncer();

  let copyState = $state<"idle" | "copied" | "failed">("idle");
  let resetTimer: ReturnType<typeof setTimeout> | undefined;

  const text = $derived(
    `Threadshot recovery codes\nEach code works once.\n\n${codes.join("\n")}\n`
  );

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      copyState = "copied";
      announcer.announce("Copied");
    } catch {
      copyState = "failed";
      announcer.announce("Couldn't copy");
    }
    clearTimeout(resetTimer);
    resetTimer = setTimeout(() => (copyState = "idle"), 2000);
  };

  $effect(() => () => clearTimeout(resetTimer));

  const download = () =>
    downloadBlob(new Blob([text], { type: "text/plain" }), "threadshot-recovery-codes.txt");
</script>

<div class="flex flex-col gap-3">
  <ol
    class="grid grid-cols-2 gap-x-6 gap-y-1.5 border border-line bg-canvas p-4 font-mono text-base tabular-nums"
    translate="no"
  >
    {#each codes as code (code)}
      <li class="select-all">{code}</li>
    {/each}
  </ol>
  <div class="flex gap-2">
    <button class="btn btn-secondary btn-sm flex-1" onclick={copy} type="button">
      {copyState === "copied" ? "Copied" : copyState === "failed" ? "Couldn't copy" : "Copy"}
    </button>
    <button class="btn btn-secondary btn-sm flex-1" onclick={download} type="button">
      Download
    </button>
  </div>
  <LiveRegion message={announcer.message} />
</div>

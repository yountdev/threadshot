<script lang="ts">
  let { codes }: { codes: string[] } = $props();

  let copyState = $state<"idle" | "copied" | "failed">("idle");
  let resetTimer: ReturnType<typeof setTimeout> | undefined;

  const text = $derived(
    `threadshot.app recovery codes\nEach code works once.\n\n${codes.join("\n")}\n`
  );

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      copyState = "copied";
    } catch {
      copyState = "failed";
    }
    clearTimeout(resetTimer);
    resetTimer = setTimeout(() => (copyState = "idle"), 2000);
  };

  const download = () => {
    const url = URL.createObjectURL(new Blob([text], { type: "text/plain" }));
    const link = document.createElement("a");
    link.download = "threadshot-recovery-codes.txt";
    link.href = url;
    link.click();
    // Revoking at once cancels the download in some WebKit versions.
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
  };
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
      <span aria-live="polite">
        {copyState === "copied" ? "Copied" : copyState === "failed" ? "Couldn't copy" : "Copy"}
      </span>
    </button>
    <button class="btn btn-secondary btn-sm flex-1" onclick={download} type="button">
      Download
    </button>
  </div>
</div>

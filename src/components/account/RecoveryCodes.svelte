<script lang="ts">
  let { codes }: { codes: string[] } = $props();

  let copied = $state(false);

  const text = $derived(
    `threadshot.app recovery codes\nEach code works once.\n\n${codes.join("\n")}\n`
  );

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      copied = true;
      setTimeout(() => (copied = false), 2000);
    } catch {
      copied = false;
    }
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
  <ol class="grid grid-cols-2 gap-x-6 gap-y-1.5 border border-line bg-canvas p-4 font-mono text-base tabular-nums">
    {#each codes as code (code)}
      <li>{code}</li>
    {/each}
  </ol>
  <div class="flex gap-2">
    <button class="btn btn-secondary btn-sm flex-1" onclick={copy} type="button">
      <span aria-live="polite">{copied ? "Copied" : "Copy"}</span>
    </button>
    <button class="btn btn-secondary btn-sm flex-1" onclick={download} type="button">
      Download
    </button>
  </div>
</div>

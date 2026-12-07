<script lang="ts">
  import { onMount } from "svelte";

  let { sections }: { sections: { id: string; label: string }[] } = $props();

  let active = $state("");
  let tabs = $state<HTMLElement>();

  // The section whose heading last passed the top of the screen, or the last
  // one once the page can't scroll any further.
  const update = () => {
    const atBottom = innerHeight + scrollY >= document.documentElement.scrollHeight - 2;
    let current = sections[0]?.id ?? "";
    for (const { id } of sections) {
      const top = document.getElementById(id)?.getBoundingClientRect().top ?? Infinity;
      if (top <= 120) {
        current = id;
      }
    }
    active = atBottom ? (sections.at(-1)?.id ?? current) : current;
  };

  onMount(() => {
    let frame = 0;
    const onScroll = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(update);
    };
    update();
    addEventListener("scroll", onScroll, { passive: true });
    addEventListener("resize", onScroll);
    return () => {
      cancelAnimationFrame(frame);
      removeEventListener("scroll", onScroll);
      removeEventListener("resize", onScroll);
    };
  });

  // Keeps the current tab in view in the phone's scrolling row.
  $effect(() => {
    const link = tabs?.querySelector<HTMLElement>(`[href="#${CSS.escape(active)}"]`);
    if (tabs && link) {
      const left = link.offsetLeft - tabs.offsetLeft;
      if (left < tabs.scrollLeft || left + link.offsetWidth > tabs.scrollLeft + tabs.clientWidth) {
        tabs.scrollTo({ left: left - 16 });
      }
    }
  });
</script>

<nav
  class="sticky top-0 z-10 -mx-4 w-auto overflow-x-auto border-b border-line bg-white px-4 lg:hidden"
  aria-label="Settings sections"
  bind:this={tabs}
>
  <ul class="flex gap-5">
    {#each sections as section (section.id)}
      <li class="shrink-0">
        <a
          class={[
            "flex min-h-11 items-center border-b-2 text-sm transition-colors duration-150",
            active === section.id ? "border-ink font-semibold text-ink" : "border-transparent text-ink-2 pointer-fine:hover:text-ink",
          ]}
          aria-current={active === section.id ? "true" : undefined}
          href="#{section.id}"
          onclick={() => (active = section.id)}
        >
          {section.label}
        </a>
      </li>
    {/each}
  </ul>
</nav>

<nav class="sticky top-8 hidden self-start lg:block" aria-label="Settings sections">
  <ul class="flex flex-col">
    {#each sections as section (section.id)}
      <li>
        <a
          class={[
            "flex min-h-10 items-center border-l-2 pl-4 transition-colors duration-150",
            active === section.id ? "border-ink font-semibold text-ink" : "border-transparent text-ink-2 pointer-fine:hover:text-ink",
          ]}
          aria-current={active === section.id ? "true" : undefined}
          href="#{section.id}"
          onclick={() => (active = section.id)}
        >
          {section.label}
        </a>
      </li>
    {/each}
  </ul>
</nav>

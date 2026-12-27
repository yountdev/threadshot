<script lang="ts">
  import UsersThree from "phosphor-svelte/lib/UsersThree";

  import { applyCensoring } from "../../../lib/censorText";
  import { editor } from "../../../lib/editor.svelte";

  let { html }: { html: string } = $props();

  const body = $derived(
    applyCensoring(html, {
      usernames: false,
      subreddits: false,
      handles: editor.isCensorUsernames,
      style: editor.redactStyle,
    })
  );
</script>

<!-- The box X puts under a post that has a Community Note. -->
<section class="mt-3 overflow-hidden rounded-2xl border border-ap-line">
  <header
    class="flex items-center gap-2 border-b border-ap-line px-3 py-2.5 text-[15px] font-bold"
  >
    <span class="text-ap-link"><UsersThree size={18} weight="fill" aria-hidden="true" /></span>
    Readers added context
  </header>
  <div class="md px-3 py-2.5 text-[15px] leading-5">
    <!-- eslint-disable-next-line svelte/no-at-html-tags -- cleaned by fetchXPost -->
    {@html body}
  </div>
</section>

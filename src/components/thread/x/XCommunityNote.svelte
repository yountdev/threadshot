<script lang="ts">
  import UsersThree from "../../icons/UsersThree.svelte";

  import { censorSafeHtml } from "../../../lib/censorText";
  import { editor } from "../../../lib/editor.svelte";
  import { sanitizeHtml, type SanitizedHtml } from "../../../lib/sanitizeHtml";

  let { html }: { html: string } = $props();

  const body: SanitizedHtml = $derived(
    censorSafeHtml(sanitizeHtml(html), {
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
    <span class="text-ap-link"><UsersThree size={18} aria-hidden="true" /></span>
    Readers added context
  </header>
  <div dir="auto" class="md px-3 py-2.5 text-[15px] leading-5">
    <!-- eslint-disable-next-line svelte/no-at-html-tags -- cleaned by sanitizeHtml -->
    {@html body}
  </div>
</section>

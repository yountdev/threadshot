<script lang="ts">
  interface Props {
    message: string;
    srOnly?: boolean;
    class?: string;
  }

  let { message, srOnly = true, class: className = "" }: Props = $props();
</script>

<span class={[srOnly && "sr-only", className]} role="status" aria-atomic="true">
  {message}
</span>

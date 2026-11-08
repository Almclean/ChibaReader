<script lang="ts">
  // App-wide fonts (bundled, offline): UI and HUD faces plus reading-font previews.
  import "@fontsource-variable/space-grotesk";
  import "@fontsource-variable/jetbrains-mono";
  import "@fontsource-variable/literata";
  import "@fontsource-variable/source-serif-4";
  import "@fontsource/atkinson-hyperlegible/400.css";
  import "$lib/effects.css";

  let { children } = $props();
</script>

{@render children()}

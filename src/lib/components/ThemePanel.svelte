<script lang="ts">
  // Theme picker: neon stays in the chrome, every page palette keeps body text calm.
  import { themes } from "$lib/settings";
  import Icon from "./Icon.svelte";

  let { themeId, onpick, onclose }: { themeId: string; onpick: (id: string) => void; onclose: () => void } = $props();
</script>

<div class="panel" role="dialog" aria-label="Theme" data-testid="theme-panel">
  <header>
    <span class="kicker">THEME</span>
    <button class="icon" aria-label="Close theme" onclick={onclose}><Icon name="close" size={16} /></button>
  </header>
  <div class="grid" role="radiogroup" aria-label="Theme">
    {#each themes as t (t.id)}
      <button role="radio" aria-checked={t.id === themeId} onclick={() => onpick(t.id)}>
        <span class="swatch" aria-hidden="true" style="background: {t.bg}">
          <span class="rail" style="background: {t.surface}; border-color: {t.accentB}"></span>
          <span class="page" style="background: {t.page}; color: {t.ink}">Aa</span>
          <span class="glow" style="background: {t.accent}; box-shadow: 0 0 8px {t.accent}"></span>
        </span>
        <span class="name">{t.name}{t.light ? " · light" : ""}</span>
      </button>
    {/each}
  </div>
</div>

<style>
  .panel {
    width: 380px;
    max-width: calc(100vw - 32px);
    display: flex;
    flex-direction: column;
    gap: 14px;
    padding: 18px;
    box-sizing: border-box;
    background: var(--raised);
    border: 1px solid var(--line);
    border-radius: 12px;
    box-shadow: 0 24px 60px rgba(0, 0, 0, 0.35);
    color: var(--ui);
  }
  header {
    display: flex;
    justify-content: space-between;
    align-items: center;
  }
  .kicker {
    font:
      500 11px "JetBrains Mono Variable",
      ui-monospace,
      monospace;
    letter-spacing: 0.24em;
    color: var(--accent);
  }
  .grid {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 10px;
  }
  .grid button {
    display: flex;
    flex-direction: column;
    gap: 8px;
    padding: 8px;
    border: 1px solid var(--line);
    border-radius: 10px;
    background: transparent;
    color: var(--ui);
    font: inherit;
    text-align: left;
    cursor: pointer;
  }
  .grid button[aria-checked="true"] {
    border-color: var(--accent);
  }
  .swatch {
    height: 64px;
    border-radius: 6px;
    display: flex;
    overflow: hidden;
  }
  .rail {
    width: 12px;
    border-right: 1px solid;
  }
  .page {
    flex: 1;
    margin: 8px;
    border-radius: 3px;
    display: grid;
    place-items: center;
    font:
      600 18px "Literata Variable",
      Georgia,
      serif;
  }
  .glow {
    width: 3px;
    margin: 10px 6px 10px 0;
    border-radius: 2px;
  }
  .name {
    font-size: 13px;
  }
  .icon {
    width: 32px;
    height: 32px;
    display: grid;
    place-items: center;
    border: 0;
    border-radius: 8px;
    background: transparent;
    color: var(--muted);
    cursor: pointer;
  }
  button:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 2px;
  }
</style>

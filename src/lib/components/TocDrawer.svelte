<script lang="ts">
  // Contents drawer (#17): nested TOC with the current chapter highlighted.
  import type { TocItem } from "@chibareader/reader-core";
  import Icon from "./Icon.svelte";

  let {
    toc,
    current,
    onselect,
    onclose,
  }: { toc: TocItem[]; current?: string; onselect: (href: string) => void; onclose: () => void } = $props();
</script>

{#snippet items(list: TocItem[], depth: number)}
  <ul role={depth === 0 ? "list" : undefined}>
    {#each list as item (item.href + item.label)}
      <li>
        <button
          class="entry"
          class:current={item.label === current}
          style="padding-left: {14 + depth * 16}px"
          aria-current={item.label === current ? "true" : undefined}
          onclick={() => onselect(item.href)}>{item.label || "Untitled section"}</button
        >
        {#if item.children.length}{@render items(item.children, depth + 1)}{/if}
      </li>
    {/each}
  </ul>
{/snippet}

<aside class="drawer" aria-label="Contents" data-testid="toc">
  <header>
    <span class="kicker">CONTENTS</span>
    <button class="icon" aria-label="Close contents" onclick={onclose}><Icon name="close" size={16} /></button>
  </header>
  <nav>
    {#if toc.length}
      {@render items(toc, 0)}
    {:else}
      <p class="empty">This book has no table of contents.</p>
    {/if}
  </nav>
</aside>

<style>
  .drawer {
    width: 320px;
    max-width: 85vw;
    display: flex;
    flex-direction: column;
    background: var(--surface);
    border-right: 1px solid var(--line);
    min-height: 0;
  }
  header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 12px 12px 8px 16px;
  }
  .kicker {
    font:
      500 12px "JetBrains Mono Variable",
      ui-monospace,
      monospace;
    letter-spacing: 0.24em;
    color: var(--accent);
  }
  nav {
    overflow-y: auto;
    padding-bottom: 16px;
  }
  ul {
    list-style: none;
    margin: 0;
    padding: 0;
  }
  .entry {
    display: block;
    width: 100%;
    min-height: 36px;
    padding: 8px 14px;
    border: 0;
    border-left: 2px solid transparent;
    background: transparent;
    color: var(--ui);
    font: inherit;
    font-size: 14px;
    line-height: 1.35;
    text-align: left;
    cursor: pointer;
  }
  @media (hover: hover) {
    .entry:hover {
      background: var(--raised);
    }
  }
  .entry.current {
    border-left-color: var(--accent);
    color: var(--accent);
    background: var(--raised);
  }
  .empty {
    padding: 0 16px;
    color: var(--muted);
    font-size: 14px;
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
  @media (hover: hover) {
    .icon:hover {
      background: var(--raised);
    }
  }
</style>

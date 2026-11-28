<script lang="ts">
  // A book's highlights, notes and bookmarks (#42), in reading order, with export (#46).
  import type { Annotation } from "$lib/annotations";
  import Icon from "./Icon.svelte";

  let {
    annotations,
    colors,
    onjump,
    ondelete,
    onexport,
    onclose,
  }: {
    annotations: Annotation[];
    colors: string[];
    onjump: (cfi: string) => void;
    ondelete: (id: string) => void;
    onexport: (format: "md" | "csv") => void;
    onclose: () => void;
  } = $props();

  let tab = $state<"all" | "highlight" | "bookmark">("all");
  const sorted = $derived(
    annotations.filter((a) => tab === "all" || a.kind === tab).sort((a, b) => (a.fraction ?? 0) - (b.fraction ?? 0)),
  );
  const pct = (f: number | null) => (f == null ? "" : `${Math.round(f * 100)}%`);
</script>

<aside class="drawer" aria-label="Notes and highlights" data-testid="annotations-panel">
  <header>
    <span class="kicker">NOTES</span>
    <button class="icon" aria-label="Close notes" onclick={onclose}><Icon name="close" size={16} /></button>
  </header>
  <div class="tabs" role="tablist">
    {#each [["all", "All"], ["highlight", "Highlights"], ["bookmark", "Bookmarks"]] as [id, label] (id)}
      <button role="tab" aria-selected={tab === id} onclick={() => (tab = id as typeof tab)}>{label}</button>
    {/each}
  </div>
  <ul>
    {#each sorted as a (a.id)}
      <li data-testid="annotation-item">
        <button class="body" onclick={() => onjump(a.cfi)}>
          <span class="meta"
            >{#if a.kind === "bookmark"}<Icon name="bookmark" size={12} />{:else}<span
                class="dot"
                style="background: {colors[a.color] ?? colors[0]}"
              ></span>{/if}
            {a.chapter ?? ""} <span class="pct">{pct(a.fraction)}</span></span
          >
          {#if a.text}<span class="text" class:quote={a.kind === "highlight"}>{a.text}</span>{/if}
          {#if a.note}<span class="note">{a.note}</span>{/if}
        </button>
        <button class="del" aria-label="Delete" title="Delete" onclick={() => ondelete(a.id)}
          ><Icon name="trash" size={14} /></button
        >
      </li>
    {:else}
      <li class="empty">Select text to highlight it, or use the bookmark button in the toolbar to mark a page.</li>
    {/each}
  </ul>
  {#if annotations.length}
    <footer>
      <span>Export</span>
      <button class="link" onclick={() => onexport("md")} data-testid="export-md">Markdown</button>
      <button class="link" onclick={() => onexport("csv")}>Readwise CSV</button>
    </footer>
  {/if}
</aside>

<style>
  .drawer {
    width: 340px;
    flex: none;
    display: flex;
    flex-direction: column;
    border-left: 1px solid var(--line);
    background: var(--surface);
    color: var(--ui);
    min-height: 0;
  }
  header {
    display: flex;
    justify-content: space-between;
    align-items: center;
    padding: 14px 14px 6px 18px;
  }
  .kicker {
    font:
      500 12px "JetBrains Mono Variable",
      ui-monospace,
      monospace;
    letter-spacing: 0.24em;
    color: var(--accent);
  }
  .tabs {
    display: flex;
    gap: 4px;
    padding: 0 14px 8px;
  }
  .tabs button {
    padding: 4px 10px;
    border: 1px solid transparent;
    border-radius: 6px;
    background: transparent;
    color: var(--muted);
    font: inherit;
    font-size: 12px;
    cursor: pointer;
  }
  .tabs button[aria-selected="true"] {
    border-color: var(--line);
    color: var(--ui);
  }
  ul {
    list-style: none;
    margin: 0;
    padding: 0 8px;
    overflow-y: auto;
    flex: 1;
  }
  li {
    display: flex;
    gap: 4px;
    border-bottom: 1px solid var(--line);
  }
  .body {
    flex: 1;
    display: flex;
    flex-direction: column;
    gap: 4px;
    padding: 10px 8px;
    border: 0;
    background: transparent;
    color: var(--ui);
    font: inherit;
    text-align: left;
    cursor: pointer;
    min-width: 0;
  }
  @media (hover: hover) {
    .body:hover {
      background: var(--raised);
    }
  }
  .meta {
    display: flex;
    align-items: center;
    gap: 6px;
    font-size: 12px;
    color: var(--muted);
  }
  .dot {
    width: 10px;
    height: 10px;
    border-radius: 5px;
  }
  .pct {
    margin-left: auto;
    font-family: "JetBrains Mono Variable", ui-monospace, monospace;
  }
  .text {
    font:
      13px/1.45 "Literata Variable",
      Georgia,
      serif;
    display: -webkit-box;
    -webkit-line-clamp: 4;
    line-clamp: 4;
    -webkit-box-orient: vertical;
    overflow: hidden;
  }
  .quote {
    border-left: 2px solid var(--accentB);
    padding-left: 8px;
  }
  .note {
    font-size: 12px;
    color: var(--accent);
  }
  .del {
    align-self: center;
    width: 28px;
    height: 28px;
    display: grid;
    place-items: center;
    border: 0;
    border-radius: 6px;
    background: transparent;
    color: var(--muted);
    cursor: pointer;
  }
  :global(html[data-touch="on"]) .del {
    width: 44px;
    height: 44px;
  }
  .empty {
    padding: 18px 10px;
    font-size: 13px;
    color: var(--muted);
    border: 0;
  }
  footer {
    display: flex;
    gap: 14px;
    align-items: center;
    padding: 12px 18px;
    border-top: 1px solid var(--line);
    font-size: 12px;
    color: var(--muted);
  }
  .link {
    padding: 0;
    border: 0;
    background: transparent;
    color: var(--accent);
    font: inherit;
    cursor: pointer;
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

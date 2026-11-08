<script lang="ts">
  // Start screen: continue reading where you left off (MVP stand-in for The Stacks, #35).
  import type { RecentBook } from "$lib/books";

  let { books, onopen }: { books: RecentBook[]; onopen: (path: string) => void } = $props();

  const fileName = (p: string) => p.split(/[\\/]/).pop() ?? p;
</script>

<section class="recent" aria-label="Continue reading" data-testid="recent-books">
  <h2 class="kicker">CONTINUE READING</h2>
  <ul>
    {#each books as b (b.key)}
      <li>
        <button disabled={!b.exists} title={b.exists ? b.path : `Missing: ${b.path}`} onclick={() => onopen(b.path)}>
          <span class="cover holo" aria-hidden="true">{(b.title ?? fileName(b.path)).slice(0, 1)}</span>
          <span class="meta">
            <span class="title">{b.title ?? fileName(b.path)}</span>
            <span class="author">{b.exists ? (b.author ?? "") : "File not found"}</span>
            <span class="bar"><span style="width: {b.fraction * 100}%"></span></span>
          </span>
          <span class="pct">{Math.round(b.fraction * 100)}%</span>
        </button>
      </li>
    {/each}
  </ul>
</section>

<style>
  .recent {
    width: min(560px, 100%);
    margin-top: 28px;
  }
  .kicker {
    margin: 0 0 10px;
    font:
      500 11px "JetBrains Mono Variable",
      ui-monospace,
      monospace;
    letter-spacing: 0.24em;
    color: var(--muted);
  }
  ul {
    list-style: none;
    margin: 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: 8px;
  }
  button {
    width: 100%;
    display: flex;
    align-items: center;
    gap: 14px;
    padding: 10px 14px;
    border: 1px solid var(--line);
    border-radius: 10px;
    background: var(--surface);
    color: var(--ui);
    font: inherit;
    text-align: left;
    cursor: pointer;
  }
  button:hover:not(:disabled) {
    border-color: var(--accent);
  }
  button:disabled {
    opacity: 0.5;
    cursor: default;
  }
  .cover {
    width: 36px;
    height: 52px;
    flex-shrink: 0;
    display: grid;
    place-items: center;
    border-radius: 3px;
    background: var(--page);
    color: var(--accentB);
    font:
      600 20px "Literata Variable",
      Georgia,
      serif;
    box-shadow: inset 0 0 0 1px var(--line);
  }
  .meta {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 3px;
  }
  .title {
    font:
      16px "Literata Variable",
      Georgia,
      serif;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .author {
    font-size: 12px;
    color: var(--muted);
  }
  .bar {
    height: 3px;
    border-radius: 2px;
    background: var(--line);
    overflow: hidden;
    margin-top: 4px;
  }
  .bar span {
    display: block;
    height: 100%;
    background: var(--accent);
  }
  .pct {
    font:
      12px "JetBrains Mono Variable",
      ui-monospace,
      monospace;
    color: var(--accent);
  }
  button:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 2px;
  }
</style>

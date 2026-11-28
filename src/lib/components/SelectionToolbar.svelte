<script lang="ts">
  // The toolbar over selected text or a clicked highlight (#42): highlight colours from the page
  // palette, a note, copy, and a quote card (#47).
  import Icon from "./Icon.svelte";

  let {
    rect,
    colors,
    current = null,
    note = "",
    onhighlight,
    onnote,
    oncopy,
    oncard,
    onlookup,
    onshare,
    ondelete,
    onclose,
  }: {
    rect: { x: number; y: number; width: number; height: number };
    /** The page palette's four highlight colours. */
    colors: string[];
    /** The colour of the highlight being edited, or null for a fresh selection. */
    current?: number | null;
    note?: string;
    onhighlight: (color: number) => void;
    onnote: (note: string) => void;
    oncopy: () => void;
    oncard: () => void;
    onlookup?: () => void;
    onshare?: () => void;
    ondelete?: () => void;
    onclose: () => void;
  } = $props();

  // svelte-ignore state_referenced_locally
  let draft = $state(note);
  let editing = $state(false);
  const touch = document.documentElement.dataset.touch === "on";
  // On a phone the toolbar is tall, so it moves to the top when the selection is low on the screen.
  const compact = document.documentElement.dataset.compact !== undefined;
  const atTop = $derived(compact && rect.y + rect.height > innerHeight * 0.55);
  const top = $derived(rect.y > 120 ? rect.y - (touch ? 66 : 54) : rect.y + rect.height + 10);
  const left = $derived(
    Math.min(Math.max(12, rect.x + rect.width / 2 - (touch ? 190 : 150)), innerWidth - (touch ? 392 : 312)),
  );
</script>

<div
  class="toolbar"
  class:top={atTop}
  role="toolbar"
  aria-label="Selection"
  tabindex="-1"
  style={touch ? undefined : `top: ${top}px; left: ${left}px`}
  data-testid="selection-toolbar"
  onkeydown={(e) => e.key === "Escape" && onclose()}
>
  {#if editing}
    <form
      onsubmit={(e) => {
        e.preventDefault();
        onnote(draft);
        editing = false;
      }}
    >
      <!-- svelte-ignore a11y_autofocus -->
      <textarea bind:value={draft} rows="3" placeholder="Note" autofocus aria-label="Note" data-testid="note-input"
      ></textarea>
      <div class="row">
        <button type="button" class="link" onclick={() => (editing = false)}>Cancel</button>
        <button type="submit" class="link strong" data-testid="note-save">Save note</button>
      </div>
    </form>
  {:else}
    {#each colors as c, i (i)}
      <button
        class="swatch"
        class:on={current === i}
        style="background: {c}"
        aria-label="Highlight colour {i + 1}"
        aria-pressed={current === i}
        data-testid="highlight-{i}"
        onclick={() => onhighlight(i)}
      ></button>
    {/each}
    <span class="sep"></span>
    <button class="tool" onclick={() => (editing = true)} title="Note" data-testid="add-note"
      ><Icon name="note" size={16} />{#if touch}<span>Note</span>{/if}</button
    >
    <button class="tool" onclick={oncopy} title="Copy"
      ><Icon name="copy" size={16} />{#if touch}<span>Copy</span>{/if}</button
    >
    {#if onlookup}
      <button class="tool" onclick={onlookup} title="Look up" data-testid="lookup-button"
        ><Icon name="search" size={16} />{#if touch}<span>Look up</span>{/if}</button
      >
    {/if}
    {#if onshare}
      <button class="tool" onclick={onshare} title="Share"><Icon name="share" size={16} /><span>Share</span></button>
    {/if}
    <button class="tool" onclick={oncard} title="Quote card" data-testid="quote-card"
      ><Icon name="card" size={16} />{#if touch}<span>Quote</span>{/if}</button
    >
    {#if ondelete}
      <button class="tool" onclick={ondelete} title="Remove highlight" data-testid="remove-highlight"
        ><Icon name="trash" size={16} />{#if touch}<span>Remove</span>{/if}</button
      >
    {/if}
  {/if}
</div>

<style>
  .toolbar {
    position: fixed;
    z-index: 25;
    display: flex;
    align-items: center;
    gap: 6px;
    padding: 6px 8px;
    border: 1px solid var(--line);
    border-radius: 10px;
    background: var(--raised);
    box-shadow: 0 12px 34px rgba(0, 0, 0, 0.4);
  }
  .swatch {
    width: 22px;
    height: 22px;
    border-radius: 11px;
    border: 2px solid transparent;
    cursor: pointer;
  }
  .swatch.on {
    border-color: var(--accent);
  }
  .sep {
    width: 1px;
    height: 20px;
    background: var(--line);
    margin: 0 2px;
  }
  .tool {
    width: 30px;
    height: 30px;
    display: grid;
    place-items: center;
    border: 0;
    border-radius: 6px;
    background: transparent;
    color: var(--ui);
    cursor: pointer;
  }
  @media (hover: hover) {
    .tool:hover {
      background: var(--surface);
    }
  }
  /* iPad: comfortable touch targets. */
  /* iPad: docked at the foot of the screen, clear of the text being selected. */
  :global(html[data-touch="on"]) .toolbar {
    left: 50%;
    bottom: calc(max(14px, env(safe-area-inset-bottom)) + var(--keyboard, 0px));
    transform: translateX(-50%);
    max-width: calc(100vw - 24px);
    box-sizing: border-box;
  }
  /* A 44pt touch area around a 30pt colour. */
  :global(html[data-touch="on"]) .swatch {
    width: 44px;
    height: 44px;
    border: 7px solid transparent;
    background-clip: padding-box;
    border-radius: 22px;
  }
  :global(html[data-touch="on"]) .swatch.on {
    outline: 2px solid var(--accent);
    outline-offset: -5px;
  }
  :global(html[data-touch="on"]) .tool {
    width: auto;
    min-width: 44px;
    height: 44px;
    display: inline-flex;
    align-items: center;
    gap: 5px;
    padding: 0 8px;
    font-size: 14px;
    white-space: nowrap;
  }
  /* A phone is too narrow for one labelled row: colours above, icons below. */
  :global(html[data-compact]) .toolbar {
    flex-wrap: wrap;
    justify-content: center;
    width: max-content;
  }
  :global(html[data-compact]) .toolbar.top {
    top: calc(max(8px, env(safe-area-inset-top)) + 4px);
    bottom: auto;
  }
  :global(html[data-compact="narrow"]) .sep {
    flex-basis: 100%;
    width: 0;
    height: 0;
    margin: 0;
  }
  :global(html[data-compact="narrow"]) .tool span {
    position: absolute;
    width: 1px;
    height: 1px;
    overflow: hidden;
    clip-path: inset(50%);
  }
  :global(html[data-compact="narrow"]) form {
    width: min(280px, calc(100vw - 48px));
  }
  form {
    display: flex;
    flex-direction: column;
    gap: 6px;
    width: 280px;
  }
  textarea {
    padding: 6px 8px;
    border: 1px solid var(--line);
    border-radius: 6px;
    background: var(--surface);
    color: var(--ui);
    font: inherit;
    font-size: 13px;
    resize: vertical;
  }
  .row {
    display: flex;
    justify-content: flex-end;
    gap: 14px;
  }
  .link {
    padding: 0;
    border: 0;
    background: transparent;
    color: var(--muted);
    font: inherit;
    font-size: 12px;
    cursor: pointer;
  }
  :global(html[data-touch="on"]) .link {
    min-height: 44px;
    padding: 0 12px;
    font-size: 14px;
  }
  .strong {
    color: var(--accent);
  }
  button:focus-visible,
  textarea:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 2px;
  }
</style>

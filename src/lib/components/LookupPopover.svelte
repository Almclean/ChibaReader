<script lang="ts">
  // Look up the selected word (#45): Wiktionary definitions and a Wikipedia summary. Online and
  // opt-in: nothing is sent until the reader allows it here, once.
  import { invoke } from "@tauri-apps/api/core";
  import { openUrl } from "@tauri-apps/plugin-opener";
  import { onMount } from "svelte";
  import { lookupDefine, lookupWikipedia, type Sense, type WikiSummary } from "$lib/books";
  import Icon from "./Icon.svelte";

  let {
    term,
    language,
    rect,
    onclose,
  }: {
    term: string;
    language?: string;
    rect: { x: number; y: number; width: number; height: number };
    onclose: () => void;
  } = $props();

  let allowed = $state<boolean | null>(null);
  let senses = $state<Sense[] | null>(null);
  let wiki = $state<WikiSummary | null>(null);
  let error = $state<string | null>(null);
  const word = $derived(term.trim().slice(0, 120));
  const top = $derived(Math.min(rect.y + rect.height + 12, innerHeight - 380));
  const left = $derived(Math.min(Math.max(12, rect.x + rect.width / 2 - 190), innerWidth - 392));

  async function run() {
    error = null;
    const [d, w] = await Promise.allSettled([lookupDefine(word, language), lookupWikipedia(word, language)]);
    senses = d.status === "fulfilled" ? d.value : [];
    wiki = w.status === "fulfilled" ? w.value : null;
    if (d.status === "rejected" && w.status === "rejected") error = String(d.reason);
  }

  async function allow() {
    allowed = true;
    await invoke("set_pref", { key: "onlineLookup", value: "true" }).catch(() => {});
    run();
  }

  onMount(async () => {
    allowed = (await invoke<string | null>("get_pref", { key: "onlineLookup" }).catch(() => null)) === "true";
    if (allowed) run();
  });
</script>

<div
  class="pop"
  role="dialog"
  aria-label="Look up {word}"
  tabindex="-1"
  style="top: {top}px; left: {left}px"
  data-testid="lookup"
  onkeydown={(e) => e.key === "Escape" && onclose()}
>
  <header>
    <span class="word">{word}</span>
    <button class="icon" aria-label="Close" onclick={onclose}><Icon name="close" size={14} /></button>
  </header>
  {#if allowed === false}
    <p class="muted">
      Look up sends the selected text, and nothing else, to Wiktionary and Wikipedia. Allow online lookup?
    </p>
    <div class="row">
      <button class="link" onclick={onclose}>Not now</button>
      <button class="primary" onclick={allow} data-testid="lookup-allow">Allow</button>
    </div>
  {:else if allowed}
    {#if error}
      <p class="muted" role="alert">{error}</p>
    {:else if senses === null}
      <p class="muted">Looking up…</p>
    {:else}
      {#each senses as s, i (i)}
        <section>
          <h4>{s.partOfSpeech}</h4>
          <ol>
            {#each s.definitions as d, j (j)}<li>{d}</li>{/each}
          </ol>
        </section>
      {/each}
      {#if wiki}
        <section class="wiki">
          <h4>Wikipedia · {wiki.title}</h4>
          <p>{wiki.extract}</p>
          {#if wiki.url}<button class="link" onclick={() => openUrl(wiki!.url)}>Read more</button>{/if}
        </section>
      {/if}
      {#if !senses.length && !wiki}<p class="muted">Nothing found.</p>{/if}
    {/if}
  {/if}
</div>

<style>
  .pop {
    position: fixed;
    z-index: 26;
    width: 380px;
    max-height: 360px;
    overflow-y: auto;
    padding: 12px 14px;
    border: 1px solid var(--line);
    border-radius: 10px;
    background: var(--raised);
    color: var(--ui);
    box-shadow: 0 16px 44px rgba(0, 0, 0, 0.42);
  }
  header {
    display: flex;
    justify-content: space-between;
    align-items: center;
  }
  .word {
    font:
      600 17px "Literata Variable",
      Georgia,
      serif;
  }
  h4 {
    margin: 10px 0 4px;
    font:
      500 10px "JetBrains Mono Variable",
      ui-monospace,
      monospace;
    letter-spacing: 0.16em;
    text-transform: uppercase;
    color: var(--accent);
  }
  ol {
    margin: 0;
    padding-left: 18px;
    font-size: 13px;
    line-height: 1.45;
  }
  .wiki p {
    margin: 0 0 6px;
    font-size: 13px;
    line-height: 1.45;
  }
  .muted {
    margin: 8px 0;
    font-size: 13px;
    color: var(--muted);
  }
  .row {
    display: flex;
    justify-content: flex-end;
    gap: 14px;
    align-items: center;
  }
  .link {
    padding: 0;
    border: 0;
    background: transparent;
    color: var(--accent);
    font: inherit;
    font-size: 12px;
    cursor: pointer;
  }
  .primary {
    padding: 5px 14px;
    border: 1px solid var(--accent);
    border-radius: 7px;
    background: transparent;
    color: var(--accent);
    font: inherit;
    font-size: 13px;
    cursor: pointer;
  }
  .icon {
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
</style>

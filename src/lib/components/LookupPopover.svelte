<script lang="ts">
  // Look up the selected word (#45). English definitions come from the bundled dictionary
  // straight away (nothing leaves the machine). Wikipedia, and Wiktionary for other languages or
  // words the dictionary lacks, are online and opt-in: nothing is sent until the reader allows it.
  import { openUrl } from "@tauri-apps/plugin-opener";
  import { onMount } from "svelte";
  import { dictionaryDefine, lookupDefine, lookupWikipedia, type Sense, type WikiSummary } from "$lib/books";
  import { loadOnlineLookup, saveOnlineLookup } from "$lib/settings";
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
  /** Offline definitions; null while loading, [] when none (or not an English book). */
  let offline = $state<Sense[] | null>(null);
  let senses = $state<Sense[] | null>(null);
  let wiki = $state<WikiSummary | null>(null);
  let error = $state<string | null>(null);
  let searched = $state(false);

  const word = $derived(term.trim().slice(0, 120));
  const english = $derived(!language || /^en([-_]|$)/i.test(language));
  const top = $derived(Math.min(rect.y + rect.height + 12, innerHeight - 380));
  const left = $derived(Math.min(Math.max(12, rect.x + rect.width / 2 - 190), innerWidth - 392));

  async function run() {
    error = null;
    searched = true;
    // Wiktionary only when the offline dictionary had nothing to say.
    const needDefinitions = !offline?.length;
    const [d, w] = await Promise.allSettled([
      needDefinitions ? lookupDefine(word, language) : Promise.resolve([]),
      lookupWikipedia(word, language),
    ]);
    senses = d.status === "fulfilled" ? d.value : [];
    wiki = w.status === "fulfilled" ? w.value : null;
    if (d.status === "rejected" && w.status === "rejected") error = String(d.reason);
  }

  async function allow() {
    allowed = true;
    await saveOnlineLookup(true);
    run();
  }

  onMount(async () => {
    offline = english ? await dictionaryDefine(word).catch(() => []) : [];
    allowed = await loadOnlineLookup();
    if (allowed) run();
  });
</script>

{#snippet senseList(list: Sense[])}
  {#each list as s, i (i)}
    <section>
      <h4>{s.partOfSpeech}</h4>
      <ol>
        {#each s.definitions as d, j (j)}<li>{d}</li>{/each}
      </ol>
    </section>
  {/each}
{/snippet}

<!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
<div class="scrim" onclick={onclose}></div>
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

  {#if offline?.length}
    <div data-testid="offline-senses">{@render senseList(offline)}</div>
  {/if}

  {#if allowed === false && offline !== null}
    <p class="muted">
      {offline.length ? "Also look it up online?" : "Not in the offline dictionary. Look it up online?"} That sends the selected
      text, and nothing else, to Wiktionary and Wikipedia.
    </p>
    <div class="row">
      <button class="link" onclick={onclose}>Not now</button>
      <button class="primary" onclick={allow} data-testid="lookup-allow">Allow</button>
    </div>
  {:else if allowed && searched}
    {#if error}
      <p class="muted" role="alert">{error}</p>
    {:else if senses === null}
      <p class="muted">Looking up…</p>
    {:else}
      {@render senseList(senses)}
      {#if wiki}
        <section class="wiki">
          <h4>Wikipedia · {wiki.title}</h4>
          <p>{wiki.extract}</p>
          {#if wiki.url}<button class="link" onclick={() => openUrl(wiki!.url)}>Read more</button>{/if}
        </section>
      {/if}
      {#if !senses.length && !wiki && !offline?.length}<p class="muted">Nothing found.</p>{/if}
    {/if}
  {:else if offline === null}
    <p class="muted">Looking up…</p>
  {/if}
</div>

<style>
  .scrim {
    display: none;
  }
  :global(html[data-touch="on"]) .scrim {
    display: block;
    position: fixed;
    inset: 0;
    z-index: 25;
    background: rgba(0, 0, 0, 0.35);
  }
  /* iPad: a bottom sheet, clear of the text being looked up. */
  :global(html[data-touch="on"]) .pop {
    top: auto !important;
    left: 0 !important;
    right: 0;
    bottom: 0;
    margin-inline: auto;
    width: min(640px, 100vw);
    max-height: 60dvh;
    border-radius: 16px 16px 0 0;
    padding-bottom: calc(12px + env(safe-area-inset-bottom));
  }
  :global(html[data-touch="on"]) .icon {
    width: 44px;
    height: 44px;
  }
  :global(html[data-touch="on"]) .link,
  :global(html[data-touch="on"]) .primary {
    min-height: 44px;
    padding: 0 12px;
    font-size: 14px;
  }
  .pop {
    box-sizing: border-box;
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
      500 12px "JetBrains Mono Variable",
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

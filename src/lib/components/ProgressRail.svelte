<script lang="ts">
  // HUD progress rail (#30): glowing fill, chapter ticks with a hover preview, monospace
  // readouts (page in chapter, time left, %). Keyboard: arrows nudge 1%, Page Up/Down jump
  // between chapters, Home/End go to the start and end.
  let {
    fraction,
    markers,
    chapter,
    page,
    minutesLeft,
    session,
    speedNote = "In this chapter, at an average reading speed",
    onseek,
  }: {
    fraction: number;
    markers: { label: string; fraction: number }[];
    chapter?: string;
    page?: { current: number; total: number };
    minutesLeft?: number;
    speedNote?: string;
    /** Minutes read this session (#51), when the timer is on. */
    session?: number;
    onseek: (fraction: number) => void;
  } = $props();

  let rail: HTMLDivElement;
  let dragging = $state(false);
  let scrub = $state<number | null>(null);
  let justScrubbed = false;
  const shown = $derived(scrub ?? fraction);
  const pct = $derived(Math.round(fraction * 100));
  const shownPct = $derived(Math.round(shown * 100));
  let hover = $state<{ x: number; label: string } | null>(null);

  const at = (clientX: number) => {
    const r = rail.getBoundingClientRect();
    return r.width > 0 ? Math.min(1, Math.max(0, (clientX - r.left) / r.width)) : 0;
  };
  /** The chapter containing a fraction: the last marker at or before it. */
  const chapterAt = (f: number) => markers.filter((m) => m.fraction <= f + 1e-9).at(-1)?.label ?? "";

  function seek(event: MouseEvent) {
    if (justScrubbed) {
      justScrubbed = false;
      return;
    }
    onseek(at(event.clientX));
  }

  function pointerDown(event: PointerEvent) {
    if (event.button !== 0) return;
    dragging = true;
    rail.setPointerCapture(event.pointerId);
    const f = at(event.clientX);
    scrub = f;
    hover = { x: f * 100, label: chapterAt(f) };
  }

  function pointerMove(event: PointerEvent) {
    const f = at(event.clientX);
    if (dragging) {
      scrub = f;
      hover = { x: f * 100, label: chapterAt(f) };
    } else if (event.pointerType !== "touch") {
      hover = { x: f * 100, label: chapterAt(f) };
    }
  }

  function pointerUp(event: PointerEvent) {
    if (!dragging) return;
    const f = scrub ?? at(event.clientX);
    dragging = false;
    scrub = null;
    hover = null;
    justScrubbed = true;
    onseek(f);
  }

  function pointerCancel() {
    dragging = false;
    scrub = null;
    hover = null;
  }

  function key(event: KeyboardEvent) {
    const starts = markers.map((m) => m.fraction);
    const next = starts.find((f) => f > fraction + 1e-4);
    const prev = starts.filter((f) => f < fraction - 1e-4).at(-1);
    const target: Record<string, number | undefined> = {
      ArrowRight: fraction + 0.01,
      ArrowLeft: fraction - 0.01,
      PageDown: next ?? 1,
      PageUp: prev ?? 0,
      Home: 0,
      End: 1,
    };
    if (!(event.key in target)) return;
    event.preventDefault();
    event.stopPropagation();
    onseek(Math.min(1, Math.max(0, target[event.key]!)));
  }

  const timeLeft = $derived(
    minutesLeft === undefined
      ? ""
      : minutesLeft < 1
        ? "under a min left"
        : minutesLeft < 60
          ? `${minutesLeft} min left`
          : `${Math.floor(minutesLeft / 60)} h ${minutesLeft % 60} min left`,
  );
</script>

<div class="hud">
  <div class="labels">
    <span class="chapter">{chapter ?? ""}</span>
    <span class="readouts">
      {#if page}<span data-testid="page-readout">p. {page.current}/{page.total}</span>{/if}
      {#if timeLeft}<span title={speedNote} data-testid="time-left">{timeLeft}</span>{/if}
      {#if session !== undefined}<span title="Reading this session" data-testid="session">{session} min read</span>{/if}
      <span class="pct" data-testid="progress" data-fraction={fraction}>{pct}%</span>
    </span>
  </div>
  <div
    class="rail"
    bind:this={rail}
    role="slider"
    tabindex="0"
    aria-label="Position in book"
    aria-valuemin={0}
    aria-valuemax={100}
    aria-valuenow={shownPct}
    aria-valuetext="{shownPct}% {chapter ?? ''}"
    aria-keyshortcuts="PageUp PageDown Home End"
    onclick={seek}
    onkeydown={key}
    onpointerdown={pointerDown}
    onpointermove={pointerMove}
    onpointerup={pointerUp}
    onpointercancel={pointerCancel}
    onmouseleave={() => !dragging && (hover = null)}
  >
    {#each markers as m (m.fraction + m.label)}
      <span class="tick" style="left: {m.fraction * 100}%"></span>
    {/each}
    <span class="fill" style="width: {shown * 100}%"></span>
    <span class="knob" style="left: {shown * 100}%"></span>
    {#if hover?.label}
      <span class="preview" style="left: {hover.x}%" aria-hidden="true">{hover.label}</span>
    {/if}
  </div>
</div>

<style>
  .hud {
    flex: 1;
    min-width: 160px;
    display: flex;
    flex-direction: column;
    gap: 6px;
  }
  .labels {
    display: flex;
    justify-content: space-between;
    gap: 12px;
    font:
      12px "JetBrains Mono Variable",
      ui-monospace,
      monospace;
    letter-spacing: 0.14em;
    color: var(--muted);
    text-transform: uppercase;
  }
  .chapter {
    overflow: hidden;
    white-space: nowrap;
    text-overflow: ellipsis;
  }
  .readouts {
    display: flex;
    gap: 14px;
    flex: none;
  }
  .pct {
    color: var(--accent);
  }
  .rail {
    position: relative;
    height: 4px;
    border-radius: 2px;
    background: var(--line);
    cursor: pointer;
    margin: 4px 0;
    touch-action: none;
  }
  .rail::before {
    content: "";
    position: absolute;
    inset: -8px 0;
  }
  :global(html[data-touch="on"]) .rail::before {
    inset: -20px 0;
  }
  :global(html[data-compact="narrow"]) .readouts {
    gap: 8px;
  }
  .rail:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 6px;
  }
  .tick {
    position: absolute;
    top: -3px;
    width: 1px;
    height: 10px;
    background: var(--muted);
    opacity: 0.45;
  }
  .fill {
    position: absolute;
    left: 0;
    top: 0;
    bottom: 0;
    border-radius: 2px;
    background: var(--accent);
    box-shadow: 0 0 10px var(--glow, var(--accent));
  }
  .knob {
    position: absolute;
    top: -4px;
    width: 12px;
    height: 12px;
    margin-left: -6px;
    border-radius: 6px;
    background: var(--surface);
    border: 2px solid var(--accent);
    box-sizing: border-box;
  }
  .preview {
    position: absolute;
    bottom: 14px;
    transform: translateX(-50%);
    max-width: 280px;
    padding: 4px 8px;
    border: 1px solid var(--line);
    border-radius: 6px;
    background: var(--raised);
    color: var(--ui);
    font:
      12px "JetBrains Mono Variable",
      ui-monospace,
      monospace;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    pointer-events: none;
    box-shadow: 0 6px 18px rgba(0, 0, 0, 0.3);
  }
</style>

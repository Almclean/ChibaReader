<script lang="ts">
  // HUD progress rail (#30 MVP slice): glowing fill, chapter ticks, click/arrow keys to seek.
  let {
    fraction,
    markers,
    chapter,
    onseek,
  }: {
    fraction: number;
    markers: { label: string; fraction: number }[];
    chapter?: string;
    onseek: (fraction: number) => void;
  } = $props();

  let rail: HTMLDivElement;
  const pct = $derived(Math.round(fraction * 100));

  function seek(event: MouseEvent) {
    const r = rail.getBoundingClientRect();
    onseek(Math.min(1, Math.max(0, (event.clientX - r.left) / r.width)));
  }

  function key(event: KeyboardEvent) {
    const d = event.key === "ArrowRight" ? 0.01 : event.key === "ArrowLeft" ? -0.01 : 0;
    if (!d) return;
    event.preventDefault();
    event.stopPropagation();
    onseek(Math.min(1, Math.max(0, fraction + d)));
  }
</script>

<div class="hud">
  <div class="labels">
    <span class="chapter">{chapter ?? ""}</span>
    <span class="pct" data-testid="progress" data-fraction={fraction}>{pct}%</span>
  </div>
  <div
    class="rail"
    bind:this={rail}
    role="slider"
    tabindex="0"
    aria-label="Position in book"
    aria-valuemin={0}
    aria-valuemax={100}
    aria-valuenow={pct}
    aria-valuetext="{pct}% {chapter ?? ''}"
    onclick={seek}
    onkeydown={key}
  >
    {#each markers as m (m.fraction + m.label)}
      <span class="tick" style="left: {m.fraction * 100}%" title={m.label}></span>
    {/each}
    <span class="fill" style="width: {fraction * 100}%"></span>
    <span class="knob" style="left: {fraction * 100}%"></span>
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
      10px "JetBrains Mono Variable",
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
  }
  .rail::before {
    content: "";
    position: absolute;
    inset: -8px 0;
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
    box-shadow: 0 0 10px var(--accent);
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
</style>

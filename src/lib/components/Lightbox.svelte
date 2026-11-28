<script lang="ts">
  // Image lightbox (#44): pan and zoom a picture from the book with the mouse (wheel zooms
  // around the pointer, drag pans, double-click toggles 2×), touch (drag, pinch) or keyboard
  // (+ / − zoom, arrows pan, 0 resets, Esc closes). R / Shift+R turn it a quarter (#133), for
  // maps and plates printed sideways.
  import type { ImageDetail } from "@chibareader/reader-core";
  import { onDestroy, onMount } from "svelte";
  import Icon from "./Icon.svelte";

  let { image, onclose }: { image: ImageDetail; onclose: () => void } = $props();

  let scale = $state(1);
  let x = $state(0);
  let y = $state(0);
  /** Quarter turns clockwise. Not wrapped, so the turn animates the short way round. */
  let turns = $state(0);
  /** Only a turn animates; dragging and zooming must follow the pointer at once. */
  let turning = $state(false);
  const sideways = $derived(Math.abs(turns) % 2 === 1);

  function turn(by: 1 | -1) {
    turning = true;
    turns += by;
  }
  let stage: HTMLDivElement;
  const MIN = 0.5;
  const MAX = 8;

  const clamp = (s: number) => Math.min(MAX, Math.max(MIN, s));

  /** Zoom by `factor` keeping the point (px, py) (relative to the stage centre) still. */
  function zoomAt(factor: number, px = 0, py = 0) {
    const next = clamp(scale * factor);
    const k = next / scale;
    x = px - (px - x) * k;
    y = py - (py - y) * k;
    scale = next;
  }

  const reset = () => ((scale = 1), (x = 0), (y = 0));

  function centre(e: { clientX: number; clientY: number }) {
    const r = stage.getBoundingClientRect();
    return [e.clientX - r.left - r.width / 2, e.clientY - r.top - r.height / 2];
  }

  function onWheel(e: WheelEvent) {
    e.preventDefault();
    const [px, py] = centre(e);
    zoomAt(e.deltaY < 0 ? 1.15 : 1 / 1.15, px, py);
  }

  // Pointer drag and two-finger pinch.
  // Plain Map on purpose: pointer positions are bookkeeping, never rendered.
  // eslint-disable-next-line svelte/prefer-svelte-reactivity
  const pointers = new Map<number, { x: number; y: number }>();
  let pinch = 0;
  let tapDown: { x: number; y: number } | null = null;
  let tapMoved = false;
  let lastTap: { time: number; x: number; y: number } | null = null;
  function down(e: PointerEvent) {
    turning = false;
    stage.setPointerCapture(e.pointerId);
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pointers.size === 1) {
      tapDown = { x: e.clientX, y: e.clientY };
      tapMoved = false;
    } else {
      tapDown = null;
      tapMoved = true;
    }
    if (pointers.size === 2) {
      const [a, b] = [...pointers.values()];
      pinch = Math.hypot(a.x - b.x, a.y - b.y);
    }
  }
  function move(e: PointerEvent) {
    const prev = pointers.get(e.pointerId);
    if (!prev) return;
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pointers.size === 2) {
      const [a, b] = [...pointers.values()];
      const d = Math.hypot(a.x - b.x, a.y - b.y);
      if (pinch) {
        const [px, py] = centre({ clientX: (a.x + b.x) / 2, clientY: (a.y + b.y) / 2 });
        zoomAt(d / pinch, px, py);
      }
      pinch = d;
    } else {
      if (tapDown && Math.hypot(e.clientX - tapDown.x, e.clientY - tapDown.y) > 12) tapMoved = true;
      x += e.clientX - prev.x;
      y += e.clientY - prev.y;
    }
  }
  function up(e: PointerEvent) {
    const singleTap = pointers.size === 1 && !tapMoved && e.pointerType === "touch";
    pointers.delete(e.pointerId);
    if (pointers.size < 2) pinch = 0;
    tapDown = null;
    if (singleTap) {
      const now = e.timeStamp;
      if (lastTap && now - lastTap.time < 300 && Math.hypot(e.clientX - lastTap.x, e.clientY - lastTap.y) < 28) {
        lastTap = null;
        if (scale > 1) reset();
        else {
          const [px, py] = centre(e);
          zoomAt(2, px, py);
        }
      } else {
        lastTap = { time: now, x: e.clientX, y: e.clientY };
      }
    }
  }

  function onKey(e: KeyboardEvent) {
    const step = 60;
    const actions: Record<string, () => void> = {
      Escape: onclose,
      "+": () => zoomAt(1.25),
      "=": () => zoomAt(1.25),
      "-": () => zoomAt(0.8),
      "0": reset,
      r: () => turn(1),
      R: () => turn(-1),
      ArrowLeft: () => (x += step),
      ArrowRight: () => (x -= step),
      ArrowUp: () => (y += step),
      ArrowDown: () => (y -= step),
    };
    const a = actions[e.key];
    if (a && !e.ctrlKey && !e.metaKey && !e.altKey) {
      e.preventDefault();
      e.stopPropagation();
      turning = e.key === "r" || e.key === "R";
      a();
    }
  }

  let closeButton: HTMLButtonElement;
  onMount(() => closeButton.focus());
  onDestroy(() => {
    if (image.temporary) URL.revokeObjectURL(image.src);
  });
</script>

<div
  class="lightbox"
  role="dialog"
  aria-modal="true"
  aria-label="Image"
  tabindex="-1"
  onkeydown={onKey}
  data-testid="lightbox"
>
  <div
    class="stage"
    bind:this={stage}
    role="img"
    aria-label={image.alt || "Image from the book"}
    onwheel={(e) => ((turning = false), onWheel(e))}
    onpointerdown={down}
    onpointermove={move}
    onpointerup={up}
    onpointercancel={up}
    ondblclick={(e) => {
      if (scale > 1) reset();
      else {
        const [px, py] = centre(e);
        zoomAt(2, px, py);
      }
    }}
  >
    <img
      src={image.src}
      alt={image.alt}
      draggable="false"
      class:sideways
      class:turning
      style="transform: translate({x}px, {y}px) scale({scale}) rotate({turns * 90}deg)"
      ontransitionend={() => (turning = false)}
      data-testid="lightbox-image"
    />
  </div>
  <div class="bar">
    <button aria-label="Rotate left" title="Rotate left (Shift+R)" onclick={() => turn(-1)}
      ><Icon name="rotateLeft" size={16} /></button
    >
    <button aria-label="Rotate right" title="Rotate right (R)" onclick={() => turn(1)}
      ><Icon name="rotateRight" size={16} /></button
    >
    <button aria-label="Zoom out" onclick={() => zoomAt(0.8)}>−</button>
    <output data-testid="lightbox-zoom">{Math.round(scale * 100)}%</output>
    <button aria-label="Zoom in" onclick={() => zoomAt(1.25)}>+</button>
    <button aria-label="Reset zoom" onclick={reset}>1:1</button>
    <button bind:this={closeButton} aria-label="Close image" onclick={onclose}><Icon name="close" size={16} /></button>
  </div>
</div>

<style>
  .lightbox {
    position: fixed;
    inset: 0;
    z-index: 40;
    background: color-mix(in srgb, var(--bg) 92%, black);
    display: flex;
    flex-direction: column;
  }
  .stage {
    flex: 1;
    overflow: hidden;
    display: grid;
    place-items: center;
    /* Turned sideways, the picture's own box can be taller than the stage: keep it centred. */
    place-content: center;
    cursor: grab;
    touch-action: none;
  }
  .stage:active {
    cursor: grabbing;
  }
  img {
    max-width: 92vw;
    max-height: calc(100dvh - 90px - env(safe-area-inset-top) - env(safe-area-inset-bottom));
    transform-origin: center;
    user-select: none;
    background: white;
  }
  /* A quarter turn swaps the picture's width and height on screen, so fit it the other way. */
  img.sideways {
    max-width: calc(100dvh - 90px - env(safe-area-inset-top) - env(safe-area-inset-bottom));
    max-height: 92vw;
  }
  :global(html:not([data-motion="off"])) img.turning {
    transition: transform 0.2s ease;
  }
  .bar {
    display: flex;
    justify-content: center;
    align-items: center;
    gap: 8px;
    padding: 12px max(12px, env(safe-area-inset-right)) calc(12px + env(safe-area-inset-bottom))
      max(12px, env(safe-area-inset-left));
  }
  :global(html[data-touch="on"]) .bar button {
    min-width: 44px;
    height: 44px;
  }
  .bar button {
    min-width: 36px;
    height: 32px;
    display: grid;
    place-items: center;
    border: 1px solid var(--line);
    border-radius: 8px;
    background: var(--surface);
    color: var(--ui);
    font: inherit;
    cursor: pointer;
  }
  output {
    min-width: 52px;
    text-align: center;
    font:
      12px "JetBrains Mono Variable",
      ui-monospace,
      monospace;
    color: var(--muted);
  }
  button:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 2px;
  }
</style>

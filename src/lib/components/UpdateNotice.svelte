<script lang="ts">
  // A newer ChibaReader is available (#61): a quiet card, never a modal. Installing downloads and
  // verifies the whole package first; if anything fails, the installed version is untouched.
  import Icon from "./Icon.svelte";

  let {
    version,
    notes,
    oninstall,
    onlater,
  }: {
    version: string;
    notes?: string;
    oninstall: (onProgress: (f: number | null) => void) => Promise<void>;
    onlater: () => void;
  } = $props();

  let phase = $state<"ready" | "installing" | "failed">("ready");
  let progress = $state<number | null>(null);

  async function install() {
    phase = "installing";
    try {
      await oninstall((f) => (progress = f));
    } catch {
      phase = "failed";
    }
  }

  const summary = $derived((notes ?? "").split("\n").find((l) => l.trim() && !l.startsWith("#")) ?? "");
</script>

<div class="update" role="status" data-testid="update-notice">
  <div class="text">
    <strong>ChibaReader {version} is available</strong>
    {#if phase === "installing"}
      <span class="muted"
        >{progress === null
          ? "Downloading…"
          : progress < 1
            ? `Downloading… ${Math.round(progress * 100)}%`
            : "Installing…"}</span
      >
    {:else if phase === "failed"}
      <span class="muted">The update couldn't be installed. Your current version is unchanged.</span>
    {:else if summary}
      <span class="muted">{summary}</span>
    {/if}
  </div>
  {#if phase !== "installing"}
    <button class="primary" onclick={install} data-testid="update-install"
      >{phase === "failed" ? "Try again" : "Restart to update"}</button
    >
    <button class="icon" aria-label="Later" title="Later" onclick={onlater}><Icon name="close" size={14} /></button>
  {/if}
</div>

<style>
  .update {
    position: fixed;
    right: 16px;
    bottom: 56px;
    z-index: 30;
    display: flex;
    align-items: center;
    gap: 12px;
    max-width: min(440px, calc(100vw - 32px));
    padding: 10px 12px 10px 14px;
    border: 1px solid var(--line);
    border-radius: 12px;
    background: var(--raised);
    color: var(--ui);
    box-shadow: 0 12px 34px rgba(0, 0, 0, 0.4);
  }
  .text {
    display: flex;
    flex-direction: column;
    gap: 2px;
    min-width: 0;
    font-size: 13px;
  }
  .muted {
    color: var(--muted);
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .primary {
    flex: none;
    padding: 6px 12px;
    border: 1px solid var(--accent);
    border-radius: 8px;
    background: transparent;
    color: var(--accent);
    font: inherit;
    font-size: 13px;
    cursor: pointer;
  }
  .icon {
    flex: none;
    display: grid;
    place-items: center;
    width: 26px;
    height: 26px;
    border: 0;
    border-radius: 6px;
    background: transparent;
    color: var(--muted);
    cursor: pointer;
  }
</style>

// Auto-update (#61). Releases on GitHub carry a signed `latest.json`; the updater only installs a
// package whose signature matches the public key built into the app, and downloads it fully
// before touching the installed copy. Checks happen at most once a day and can be turned off.
import { invoke } from "@tauri-apps/api/core";
import { check, type Update } from "@tauri-apps/plugin-updater";
import { relaunch } from "@tauri-apps/plugin-process";

export interface UpdatePrefs {
  /** Check for updates on launch (at most daily). */
  auto: boolean;
  /** When the last check ran (ms since epoch). */
  lastCheck: number;
}

const KEY = "updates";
export const CHECK_EVERY = 24 * 60 * 60 * 1000;

export function parseUpdatePrefs(raw: string | null): UpdatePrefs {
  try {
    const p = raw ? (JSON.parse(raw) as Partial<UpdatePrefs>) : {};
    return {
      auto: p.auto !== false,
      lastCheck: typeof p.lastCheck === "number" && Number.isFinite(p.lastCheck) ? p.lastCheck : 0,
    };
  } catch {
    return { auto: true, lastCheck: 0 };
  }
}

/** Whether a launch-time check is due. */
export const checkDue = (prefs: UpdatePrefs, now: number): boolean =>
  prefs.auto && (now - prefs.lastCheck >= CHECK_EVERY || prefs.lastCheck > now);

/** Linux packages and the Flatpak update through the system; only the AppImage updates itself. */
export const updatesSupported = () => invoke<boolean>("updates_supported").catch(() => false);

export async function loadUpdatePrefs(): Promise<UpdatePrefs> {
  return parseUpdatePrefs(await invoke<string | null>("get_pref", { key: KEY }).catch(() => null));
}

export const saveUpdatePrefs = (prefs: UpdatePrefs) =>
  invoke("set_pref", { key: KEY, value: JSON.stringify(prefs) }).catch(() => {});

/** Ask GitHub for a newer release. Null when up to date (or offline). */
export async function findUpdate(): Promise<Update | null> {
  try {
    return await check({ timeout: 15_000 });
  } catch {
    // Offline, GitHub unreachable, or no release with a manifest yet: try again another day.
    return null;
  }
}

/** Download, verify and install, reporting progress (0–1, or null when the size is unknown), then restart. */
export async function installUpdate(update: Update, onProgress: (f: number | null) => void): Promise<void> {
  let total = 0;
  let done = 0;
  await update.downloadAndInstall((event) => {
    if (event.event === "Started") total = event.data.contentLength ?? 0;
    else if (event.event === "Progress") {
      done += event.data.chunkLength;
      onProgress(total ? Math.min(1, done / total) : null);
    } else onProgress(1);
  });
  await relaunch();
}

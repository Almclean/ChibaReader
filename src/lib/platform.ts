import { invoke } from "@tauri-apps/api/core";

export interface PlatformInfo {
  os: string;
  webviewChromiumMajor: number | null;
  fontScale: number | null;
}

export const getPlatformInfo = (): Promise<PlatformInfo> =>
  invoke<PlatformInfo>("platform_info").catch(() => ({
    os: "unknown",
    webviewChromiumMajor: null,
    fontScale: null,
  }));

export const setSystemBars = (dark: boolean | null, reading: boolean) =>
  invoke("set_system_bars", { dark, reading }).catch(() => {});

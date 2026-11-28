import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";

export interface ProStatus {
  isPro: boolean;
  supported: boolean;
  freeBookLimit: number;
  activeBooks: number;
}

export interface RestoreResult {
  status: "restored" | "notFound" | "failed";
  isPro: boolean;
  message: string;
}

export const getProStatus = () => invoke<ProStatus>("pro_status");
export const presentPaywall = () => invoke<void>("pro_present_paywall");
export const restorePurchases = () => invoke<RestoreResult>("pro_restore_purchases");
export const onProStatusChanged = (cb: (status: { isPro: boolean }) => void) =>
  listen<{ isPro: boolean }>("pro-status-changed", (e) => cb(e.payload));

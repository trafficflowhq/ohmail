"use client";

import { createContext, useContext, useSyncExternalStore } from "react";
import { watchVisibleReturn } from "./document-hidden.js";

/** The native network reading for a shell running in a WebView. */
export const NetworkContext = createContext<{
  read(): boolean;
  subscribe(changed: () => void): () => void;
} | null>(null);

/**
 * The browser's own offline fact. `navigator.onLine === false` is the one trustworthy reading —
 * the OS reports no route out; `true` promises nothing (a captive portal reads `true`). Read
 * through a store so a consumer re-renders on the `online`/`offline` events rather than polling,
 * and `true` on the server, where the question has no subject.
 */
export function subscribeBrowserNetwork(onOnline: () => void, onOffline = onOnline): () => void {
  window.addEventListener("online", onOnline);
  window.addEventListener("offline", onOffline);
  return () => {
    window.removeEventListener("online", onOnline);
    window.removeEventListener("offline", onOffline);
  };
}

/** The latest network reading, including at a press before the next subscribed render. */
export function browserOnlineNow(): boolean {
  try {
    return navigator.onLine !== false;
  } catch {
    return true;
  }
}

/**
 * Back can restore a cached tab with no `online` event, so snapshot consumers also watch
 * `pageshow` and visible returns and re-read the network themselves. The plain network
 * subscriber stays event-only, so it never hears a made-up network event.
 */
export function subscribeOnlineSnapshot(changed: () => void): () => void {
  const dropNetwork = subscribeBrowserNetwork(changed);
  const dropShown = watchVisibleReturn(changed);
  globalThis.addEventListener("pageshow", changed);
  return () => {
    globalThis.removeEventListener("pageshow", changed);
    dropShown();
    dropNetwork();
  };
}

export function useBrowserOnline(): boolean {
  const network = useContext(NetworkContext);
  return useSyncExternalStore(
    network?.subscribe ?? subscribeOnlineSnapshot,
    network?.read ?? browserOnlineNow,
    () => true,
  );
}

interface SavingConnection extends EventTarget {
  readonly saveData?: boolean;
}
const connection = (): SavingConnection | undefined =>
  (globalThis as { navigator?: { connection?: SavingConnection } }).navigator?.connection;

/** The device asks to save data. A browser or a shell that cannot say reads as no. */
export function dataSavedNow(): boolean {
  return connection()?.saveData === true;
}

export function subscribeDataSaving(changed: () => void): () => void {
  const link = connection();
  link?.addEventListener?.("change", changed);
  return () => link?.removeEventListener?.("change", changed);
}

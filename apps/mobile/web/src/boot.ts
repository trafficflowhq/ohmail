/**
 * THE PAGE'S FIRST MODULE, imported before every other: the bridge, and the words door installed on
 * the page's storage before anything else can write to it.
 */
import "./webview-uuid";
import { createBridge, note, type Bridge } from "./bridge";
import { installKeptStorage, type KeptStorage } from "./kept-storage";
import { lost } from "./engine-package";
import { pagePort } from "./port";

const epoch = new URLSearchParams(location.search).get("epoch") ?? "";
const port = pagePort();

export const bridge: Bridge | null = port && epoch ? createBridge(port, epoch) : null;

// The native keeper still holds the journal when WebKit denies its origin
// storage. Give this page a fresh working copy for adopt and the same bridge.
function pageStorage() {
  try {
    const storage = globalThis.localStorage;
    void storage.length;
    return storage;
  } catch {
    lost("keeper");
    class PageCopy {
      private readonly values = new Map<string, string>();
      get length() { return this.values.size; }
      key(index: number) { return [...this.values.keys()][index] ?? null; }
      getItem(key: string) { return this.values.get(key) ?? null; }
      setItem(key: string, value: string) { this.values.set(key, value); }
      removeItem(key: string) { this.values.delete(key); }
      clear() { this.values.clear(); }
    }
    const copy = new PageCopy();
    Object.defineProperty(globalThis, "localStorage", { configurable: true, value: copy });
    return copy;
  }
}

export const kept: KeptStorage | null = bridge === null ? null : installKeptStorage(
  pageStorage(),
  (key, value) => bridge.request("keep", { key, value }).then((a) => a.kept),
  () => note(bridge, "keeperRefused"),
);

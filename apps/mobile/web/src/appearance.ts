import type { Appearance, Signal } from "@ohmail/app/host";
import type { Bridge } from "./bridge";
import { dispatchAll } from "./cells";
import type { DoorBridge } from "./door/bridge";

const DARK = "(prefers-color-scheme: dark)";

/** Android reports its configuration even when the WebView's media query stays light. */
export function systemAppearance(
  win: Window = window,
  bridge?: Pick<Bridge, "on"> | Pick<DoorBridge, "on">,
): Signal<Appearance> {
  const query = win.matchMedia?.(DARK) ?? null;
  const listeners = new Set<() => void>();
  let native: "light" | "dark" | undefined;
  let held: Appearance = { face: "paper", scheme: query?.matches ? "dark" : "light" };
  const read = () => {
    const scheme = native ?? (query?.matches ? "dark" : "light");
    if (scheme !== held.scheme) held = { face: "paper", scheme };
    return held;
  };
  const announce = () => {
    const previous = held;
    if (read() !== previous) dispatchAll(listeners);
  };
  bridge?.on((event) => {
    if (event.type !== "appearance" || (event.scheme !== "light" && event.scheme !== "dark")) return;
    native = event.scheme;
    announce();
  });
  query?.addEventListener("change", announce);
  return {
    read,
    subscribe(changed) {
      listeners.add(changed);
      return () => { listeners.delete(changed); };
    },
  };
}

/**
 * WHAT THE PHONE'S PAGE HANDS THE FRAME: the places it mounts, the address, the window and the look. The page is a
 * browser's page, so the address is its fragment and the window its own; each change of the fragment is also told to
 * native, which keeps it to bring a page whose process ended back to the same place. The places come from the app the
 * page is built for (`mounted.<app>.ts`, chosen by the page's build).
 */
import { PLACE_IDS, STAGE_IDS, type FramePlaces, type FrameStages } from "@ohmail/app/frame/contract";
import type { Appearance, FrameSupplies, HostAddress, HostContract, Signal } from "@ohmail/app/host";
import { NONE } from "@ohmail/app/host/contract";
import { browserWindowFacts, fragmentAddress } from "@ohmail/app/host/browser/navigation";
import type { Bridge } from "./bridge";
import type { DoorBridge } from "./door/bridge";

/** What an app mounts. One file per app answers it (`./mounted`, the page's build picks it). */
export interface Mounted {
  readonly places: FramePlaces;
  readonly stages: FrameStages;
  readonly calendar?: FrameSupplies["calendar"];
  readonly reader: FrameSupplies["reader"];
  readonly above: FrameSupplies["above"];
  readonly mailboxWires?: Pick<HostContract["wires"], "mailboxes" | "connect">;
}

/** Every place and stage none: the frame with its dock and nothing in it. */
export function nothingMounted(): Mounted {
  return {
    places: Object.fromEntries(PLACE_IDS.map((id) => [id, NONE])) as unknown as FramePlaces,
    stages: Object.fromEntries(STAGE_IDS.map((id) => [id, NONE])) as unknown as FrameStages,
    reader: NONE,
    above: NONE,
  };
}

/** The address the frame reads and writes; every change of it, the frame's or back's, is told to `kept` for the page's life. */
export function keptAddress(inner: HostAddress, kept: (fragment: string) => void): HostAddress {
  let told = inner.read();
  inner.subscribe(() => {
    const now = inner.read();
    if (now === told) return;
    told = now;
    kept(now);
  });
  return inner;
}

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
    if (read() !== previous) for (const changed of listeners) changed();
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

/**
 * The page's supplies. `place` is where native says the last page stood; the address is put back there before the
 * frame first reads it. Signing in again is native's (the connection layer leaves the shell on a refusal), so the
 * frame is offered no control of its own: `recover` is `none`.
 */
export function phoneFrameSupplies(
  mounted: Mounted, place: string | null, kept: (fragment: string) => void, win: Window = window,
  appearance = systemAppearance(win),
): FrameSupplies {
  const address = fragmentAddress(win);
  if (place !== null && place !== "" && address.read() !== place) address.write(place, "replace");
  return {
    places: mounted.places,
    stages: mounted.stages,
    reader: mounted.reader,
    above: mounted.above,
    // A phone shell holds no keyboard registry, so it hands no over.
    overs: { palette: NONE, keys: NONE },
    address: keptAddress(address, kept),
    window: browserWindowFacts(win),
    appearance,
    calendar: mounted.calendar ?? NONE,
    recover: NONE,
  };
}

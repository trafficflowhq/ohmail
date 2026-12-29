import type { PanelMenu } from "../keys.js";
import type { Placed } from "./panel-verbs.js";

export function openScreening(root: HTMLElement | null, fallback?: () => void): void {
  const opener = root?.querySelector<HTMLButtonElement>('button[data-id="screening"]:not([hidden])');
  if (opener) opener.click();
  else fallback?.();
}

export const isPicker = (id: string): boolean => id === "resurface" || id === "tag" || id === "move";
export function menuAnchor(root: HTMLElement | null, which: PanelMenu): HTMLElement | null {
  const target = isPicker(which) || which === "place" ? which : null;
  const own = target ? root?.querySelector<HTMLElement>(`[data-id="${target}"]:not([hidden])`) : null;
  return own ?? root?.querySelector<HTMLElement>("[data-more]") ?? null;
}

/* The order the panel draws them in behind More: the read verb last, unless the phone wants it first. */
export function orderActions(
  behind: readonly Placed[],
  withPlace: boolean,
  phone: boolean,
): readonly Placed[] {
  return withPlace && phone
    ? [...behind.filter((v) => v.id === "read"), ...behind.filter((v) => v.id !== "read")]
    : [...behind.filter((verb) => verb.id !== "read"), ...behind.filter((verb) => verb.id === "read")];
}

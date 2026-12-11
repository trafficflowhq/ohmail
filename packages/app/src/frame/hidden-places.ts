/**
 * THE PLACES A GROUND HIDES. A place whose standing is the person's own setting (Action, while its switch is off)
 * keeps its registration; the ground that knows the setting names it here, and the rail, the dock, the phone's More
 * and the place keys pass it by. The place the app stands on is never hidden from the rail: a walk away is its own.
 * Outside a ground (a part drawn alone) nothing is named: null.
 */
import { createContext, useContext } from "react";

const NOTHING: ReadonlySet<string> = new Set();

export const HiddenPlaces = createContext<ReadonlySet<string> | null>(null);

/** The places hidden where this is read: none outside a ground that names some. */
export function useHiddenPlaces(): ReadonlySet<string> {
  return useContext(HiddenPlaces) ?? NOTHING;
}

/** Whether a ground stands here and shows the place: what a part that reads the ground asks before it does. */
export function useGroundShows(place: string): boolean {
  const hidden = useContext(HiddenPlaces);
  return hidden !== null && !hidden.has(place);
}

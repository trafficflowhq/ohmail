/**
 * THE FRAME WRITES THE PLACES' COUNTS: a place gives its count as a number, and the frame alone writes it, the way
 * the folder rail writes it, in the person's language — in the side bar's badge, in the name said to a screen
 * reader, and on the phone's dock, whose kit parts take the figure as text.
 */
import type { PlaceRail } from "./contract.js";

/** The dock's hook: the registration's own hook, its number written by the frame instead. */
export function railCountHook(
  useCount: NonNullable<PlaceRail["useCount"]>,
  locale: string,
): () => { count: string; hot: boolean } | null {
  return () => {
    const found = useCount() ?? null;
    return found === null ? null : { count: found.count.toLocaleString(locale), hot: found.hot };
  };
}

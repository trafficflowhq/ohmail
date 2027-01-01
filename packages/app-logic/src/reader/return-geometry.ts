import { startTransition, useEffect, useLayoutEffect, useState } from "react";

/** Reserve the previous letter boxes until the remounted bodies get their first measurement. */
export function useReturnGeometry(port: HTMLElement | null, heights?: ReadonlyMap<string, number>) {
  // Letter draws the body in a transition after its head. Release the boxes with that transition.
  const [drawn, setDrawn] = useState(false);
  useEffect(() => {
    if (heights && port) startTransition(() => setDrawn(true));
  }, [port, heights]);
  useLayoutEffect(() => {
    if (!port || !heights || drawn) return;
    const held: HTMLElement[] = [];
    for (const letter of port.querySelectorAll<HTMLElement>("[data-conv-id]")) {
      const height = heights.get(letter.dataset.convId!);
      if (height) {
        letter.style.minHeight = `${height}px`;
        held.push(letter);
      }
    }
    return () => {
      for (const letter of held) letter.style.removeProperty("min-height");
    };
  }, [port, heights, drawn]);
}

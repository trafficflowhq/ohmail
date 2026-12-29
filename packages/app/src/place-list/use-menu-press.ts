/**
 * How a menu came to stand: a keyboard entry carries the keys into the menu, a pointer entry leaves
 * them on the opener. One press per menu, told apart by the pointer's detail.
 */
import { useState } from "react";

export function useMenuPress() {
  const [state, setState] = useState<"keyboard" | "pointer" | null>(null);
  return {
    open: state !== null,
    keyboard: state === "keyboard",
    close: () => setState(null),
    toggle: ({ detail }: { detail: number }) =>
      setState((was) => (was === null ? (detail === 0 ? "keyboard" : "pointer") : null)),
  };
}

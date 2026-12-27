import { useLayoutEffect, useRef } from "react";

import type { Text } from "./reader.js";

/** The translator for a result that lands after a press: the language on screen when it lands, not when the press began. */
export function useResultText<T extends Text | ((namespace: string) => Text)>(t: T) {
  const words = useRef(t);
  useLayoutEffect(() => {
    words.current = t;
  }, [t]);
  return words;
}

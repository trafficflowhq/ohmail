"use client";

import { useCallback, useState } from "react";

/** How a refusal is said with the page's words of the moment. */
export type Say<W> = (words: W) => string;

/**
 * A REFUSAL IS KEPT AS WHAT IT SAYS, NEVER AS FINISHED WORDS: it is worded at each draw, so it follows the language
 * switch that stands over it. `words` are the page's translators of this draw.
 */
export function useSaidNow<W>(words: W): [string | null, (say: Say<W> | null) => void] {
  const [held, setHeld] = useState<{ say: Say<W> } | null>(null);
  const said = useCallback((say: Say<W> | null): void => setHeld(say === null ? null : { say }), []);
  return [held === null ? null : held.say(words), said];
}

import { useEffect, useRef, useState, type RefObject } from "react";
import type { Shown, WantedField } from "@ohmail/app-logic/mailboxes/connect/model";

/** The field a press could not go on with takes the keys, at each such press; the sentence at the press says why. */
export function useWantedKeys<T extends HTMLElement>(
  shown: Shown | null,
  field: WantedField,
  own?: RefObject<T | null>,
): RefObject<T | null> {
  const made = useRef<T | null>(null);
  const ref = own ?? made;
  useEffect(() => {
    if (shown?.wants === field) ref.current?.focus();
  }, [shown, field, ref]);
  return ref;
}

/**
 * A folded part of the form that opens for a refusal it can mend, once each: in the draw that says it, so the field
 * asked for is there to take the keys. The person folds it again as they like.
 */
export function useOpensFor(shown: Shown | null, mends: boolean): [boolean, (open: boolean) => void] {
  const [open, setOpen] = useState(false);
  const [seen, setSeen] = useState(shown);
  if (seen !== shown) {
    setSeen(shown);
    if (shown !== null && mends) setOpen(true);
  }
  return [open, setOpen];
}

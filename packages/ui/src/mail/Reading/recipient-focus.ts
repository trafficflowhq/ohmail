import type { FocusEvent, FocusEventHandler, RefObject } from "react";

/** The disclosure button a return lands on: the one of a field, or the first that stands. */
export function disclosureFor(host: HTMLElement, word: string | null) {
  const candidates = [...host.querySelectorAll<HTMLButtonElement>("button[data-details]")];
  return candidates.find((candidate) => candidate.dataset.details === word) ?? candidates[0];
}

/** Remembers which field the focused control stands in, then hands the event on, so a cut name
 * passes its place back to its own field and not to the first one. */
export function fieldPlace(focusedField: RefObject<string | null>, place: { onFocus: FocusEventHandler }) {
  return (event: FocusEvent<HTMLElement>) => {
    const field = (event.target as HTMLElement).closest<HTMLElement>("[data-recipient-field]");
    focusedField.current = field?.dataset.recipientField ?? null;
    place.onFocus(event);
  };
}

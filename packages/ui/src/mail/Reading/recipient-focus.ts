import type { FocusEvent, FocusEventHandler, RefObject } from "react";

/** The button a return lands on: the disclosure of a field, the first that stands, or, with no disclosure left,
 * the last standing name of the field. */
export function disclosureFor(host: HTMLElement, word: string | null) {
  const candidates = [...host.querySelectorAll<HTMLButtonElement>("button[data-details]")];
  const disclosed = candidates.find((candidate) => candidate.dataset.details === word) ?? candidates[0];
  if (disclosed) return disclosed;
  const field = [...host.querySelectorAll<HTMLElement>("[data-recipient-field]")].find(
    (element) => element.dataset.recipientField === word,
  );
  const people = field?.querySelectorAll<HTMLButtonElement>("button.oh-messagehead-person:not(:disabled)");
  return people?.[people.length - 1];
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

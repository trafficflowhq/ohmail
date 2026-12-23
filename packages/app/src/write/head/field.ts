import { parseRecipients } from "@ohmail/app-logic/writing/compose";

/**
 * A FIELD OF THE LETTER BY ITS NAME (To, the subject), found inside the letter's own sheet, the one the kit's composer
 * hands its ref: never by a search of the whole page, where another letter's or a panel's control can wear the name.
 */
export function fieldIn(sheet: HTMLElement | null, name: string): HTMLElement | undefined {
  return [...(sheet?.querySelectorAll<HTMLElement>('[role="combobox"], input, textarea') ?? [])].find(
    (field) => field.getAttribute("aria-label") === name,
  );
}

/** The address in a wire entry ("Name <a@b>" or "a@b"), and the name it wears. */
export function nameOf(entry: string): { name: string; address?: string } {
  const person = parseRecipients(entry).addresses[0];
  return person && entry.endsWith(">")
    ? { name: person.name ?? person.address, address: person.address }
    : { name: entry.trim() };
}

import { cssRect } from "../../base/index.js";

/**
 * HOW A FOLDED RECIPIENTS LINE FITS ITS ROOM (`MessageHead`): which fields cut a name short, and so show one person
 * fewer, and whether the line's disclosures run past its edge. Each reads the laid-out page.
 */
export function recipientDisclosuresOverflow(row: HTMLElement): boolean {
  if (row.closest("[data-preview], [data-stream-window]")) return false;
  const edge = cssRect(row).right;
  return [...row.querySelectorAll<HTMLButtonElement>("button[data-details]")].some(
    (button) => cssRect(button).right > edge + 1,
  );
}

export function recipientFit(
  line: HTMLElement,
  groups: readonly { readonly word: string }[],
  shown: ReadonlyArray<readonly unknown[]>,
): Record<string, number> {
  const clipped = [...line.querySelectorAll<HTMLElement>("[data-recipient-field]")].filter((field) =>
    [...field.querySelectorAll<HTMLElement>("button:not([data-details])")].some(
      (name) => name.clientWidth > 0 && name.scrollWidth > name.clientWidth + 1,
    ),
  );
  const less: Record<string, number> = {};
  for (const field of clipped) {
    const name = field.dataset.recipientField!;
    const at = groups.findIndex((group) => group.word === name);
    const count = shown[at]?.length ?? 0;
    if (count > 1) less[name] = count - 1;
  }
  return less;
}

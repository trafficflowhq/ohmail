/** The reading column's tag offers for the palette, as one list: off while letters are picked beside it. */
import type { TagEntity } from "@ohmail/wire";
import type { PaletteOffer } from "../frame/contract.js";

export function columnTagOffers(
  label: (name: string) => string,
  tags: readonly TagEntity[],
  toggle: ((tagId: string, name: string, on: boolean) => void) | null,
  tagged: readonly string[],
  standing: boolean,
): PaletteOffer[] {
  return tags.map(({ id, name }) => ({
    id: `mail.tag.${id}`,
    label: label(name),
    icon: "tags",
    disabled: standing,
    run: () => toggle?.(id, name, !tagged.includes(id)),
  }));
}

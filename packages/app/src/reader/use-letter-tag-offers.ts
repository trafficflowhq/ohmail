import type { EngineMessage, TagDTO } from "@ohmail/wire";
import type { ListVerbs } from "@ohmail/app-logic/place-list";
import { usePaletteOffers } from "../frame/commands.js";
import { useTagsPreference } from "../tags/preference.js";
import { useText } from "../text/index.js";

export function useLetterTagOffers(
  tags: readonly Pick<TagDTO, "id" | "name">[],
  letter: EngineMessage | null,
  toggle: ListVerbs["toggleTag"] | undefined,
  pickedCount = 0,
): void {
  const t = useText("palette");
  /* A single-letter toggle cannot stand in for a selection: while letters are picked, the command is off. */
  const opened = pickedCount === 0 ? letter : null;
  const { enabled } = useTagsPreference();
  usePaletteOffers(
    "mail",
    (enabled ? tags : []).map((tag) => ({
      id: `mail.tag.${tag.id}`,
      label: t("tagToggle", { name: tag.name }),
      icon: "tags",
      disabled: opened === null || toggle === undefined,
      run: () => {
        if (opened !== null) toggle?.(opened.id, tag.id, !opened.labels?.includes(tag.id));
      },
    })),
    true,
  );
}

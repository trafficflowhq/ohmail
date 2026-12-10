import type { EngineMessage, TagDTO } from "@ohmail/wire";
import type { ListVerbs } from "@ohmail/app-logic/place-list";
import { usePaletteOffers } from "../frame/commands.js";
import { useTagsPreference } from "../tags/preference.js";
import { useText } from "../text/index.js";

export function useLetterTagOffers(
  tags: readonly Pick<TagDTO, "id" | "name">[],
  opened: EngineMessage | null,
  toggle: ListVerbs["toggleTag"] | undefined,
): void {
  const t = useText("palette");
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

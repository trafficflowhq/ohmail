import { useEngineOrNull } from "@ohmail/app-logic/engine";
import type { EngineMessage, ScreenerSenderDTO } from "@ohmail/wire";
import type { RowContact } from "../../place-list/use-row-contact.js";
import { usePressWhereOn } from "../../frame/room.js";
import { useText } from "../../text/index.js";
import type { RowPlace, RowSwipe } from "@ohmail/ui/mail";
import { useRowSwipe } from "../../touch/index.js";

export function useScreenedRow(
  sender: ScreenerSenderDTO,
  places?: RowPlace["choices"],
  id?: string,
  contact?: RowContact,
) {
  const engine = useEngineOrNull();
  const press = usePressWhereOn();
  const reader = useText("reader");
  const label = useText("screening")("choosePlace");
  const letter =
    id && places && sender.segment === "screened_out"
      ? engine?.verbRead().get<EngineMessage>("message", id)
      : null;
  const card = letter ? contact?.screen(letter) : undefined;
  const quick = places?.find((p) => p.suggested) ?? (sender.segment === "waiting" ? undefined : places?.[0]);
  const swipe: RowSwipe | undefined = useRowSwipe(
    sender.id,
    places?.length
      ? {
          right: quick
            ? { label: quick.label, icon: quick.icon, press: quick.onPress }
            : { label, icon: "screener", press: () => swipe?.tray?.show() },
          tray: {
            label,
            choices: [
              ...places.map((p) => ({
                label: p.word,
                suggested: p.suggested,
                description: p.label,
                icon: p.icon,
                press: p.onPress,
              })),
              ...(card ? [{ label: reader("verb.more"), icon: "more" as const, press: card }] : []),
            ],
          },
          left: letter
            ? {
                label: reader("verb.markRead"),
                icon: "read",
                press: () => {
                  void press?.mutateAndReport(
                    { kind: "mark_seen", messageIds: sender.held.map((m) => m.id), unread: false },
                    null,
                  );
                },
              }
            : undefined,
        }
      : {},
  );
  return places?.length ? swipe : undefined;
}

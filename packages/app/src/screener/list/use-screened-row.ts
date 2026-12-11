import { useEngineOrNull } from "@ohmail/app-logic/engine";
import type { EngineMessage, ScreenerSenderDTO } from "@ohmail/wire";
import type { RowContact } from "../../place-list/use-row-contact.js";
import { usePressWhereOn } from "../../frame/room.js";
import { useText } from "../../text/index.js";
import { useRowRoutes } from "../../reader/contact/route-sender.js";
import { useRowSwipe } from "../../touch/index.js";

export function useScreenedRow(
  sender: ScreenerSenderDTO,
  id?: string,
  contact?: RowContact,
  picking?: boolean,
) {
  const engine = useEngineOrNull();
  const press = usePressWhereOn();
  const label = useText("reader")("verb.markRead");
  const letter =
    id && !picking && sender.segment === "screened_out"
      ? engine?.verbRead().get<EngineMessage>("message", id)
      : null;
  const route = useRowRoutes("screened")(letter ?? null, letter ? contact?.screen(letter) : undefined);
  const swipe = useRowSwipe(
    sender.id,
    route
      ? {
          right: route.right,
          tray: route.tray,
          left: {
            label,
            icon: "read",
            press: () => {
              void press?.mutateAndReport(
                { kind: "mark_seen", messageIds: sender.held.map((m) => m.id), unread: false },
                null,
              );
            },
          },
        }
      : {},
  );
  return route ? { places: route.places, swipe } : undefined;
}

import { useRef, useState, type RefObject } from "react";
import { useOptionalKeyBindings, useZoneIs } from "@ohmail/app-logic/keys";
import type { EngineMessage } from "@ohmail/wire";
import { useFrame } from "../../frame/commands.js";
import { useRowContact } from "../../place-list/use-row-contact.js";
import { useText } from "../../text/index.js";
import { PlaceMenu, usePlaceMenu } from "./PlaceMenu.js";

export function RowPlaceMenu({
  letter,
  scroller,
}: {
  letter: EngineMessage;
  scroller: RefObject<HTMLElement | null>;
}) {
  const { plan, route } = useFrame();
  const inList = useZoneIs("list");
  const contact = useRowContact();
  const [open, setOpen] = useState(false);
  const anchor = useRef<HTMLElement | null>(null);
  const place = usePlaceMenu(letter, contact.screen(letter), plan.device === "phone", true);
  const text = useText("screening");
  useOptionalKeyBindings(
    // An open Ohbox letter already supplies this shortcut in the reader.
    place && (inList || route.open === null) && !(route.place === "ohbox" && route.open === letter.id)
      ? [
          {
            chord: "s",
            group: "message",
            label: text("routeKey"),
            run() {
              const rows = scroller.current?.querySelectorAll<HTMLElement>(".oh-row[data-id]");
              anchor.current =
                Array.from(rows ?? []).find(
                  (row) =>
                    row.dataset.messageId === letter.id ||
                    row.dataset.id === letter.id ||
                    row.dataset.ids?.split(" ").includes(letter.id),
                ) ?? null;
              if (anchor.current) setOpen(true);
            },
          },
        ]
      : [],
  );
  return (
    <>
      {place && (
        <PlaceMenu armed place={place.menu} open={open} close={() => setOpen(false)} anchor={anchor} />
      )}
      {contact.card}
    </>
  );
}

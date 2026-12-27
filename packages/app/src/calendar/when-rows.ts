import type { KeyboardEvent, MouseEvent } from "react";
import { type EventFormRow } from "@ohmail/ui/calendar";
import { dayShort } from "@ohmail/app-logic/calendar";
import type { Text } from "../text/index.js";
import { elapsedWords } from "./event-words.js";
import { endDayOf, draftTimes, toggleDraftAllDay, type EventDraft } from "./event-draft.js";
import { zoneName } from "./zone-names.js";

export type MenuAnchor =
  | { kind: "date" | "end" | "calendar" | "busy" | "zone" | "repeat"; anchor: HTMLElement }
  | { kind: "time"; field: "from" | "to"; anchor: HTMLElement };

interface WhenProps {
  readonly draft: EventDraft;
  readonly today: string;
  readonly change: (edit: Partial<EventDraft>) => void;
  readonly t: Text;
  readonly locale: string;
  readonly menu: MenuAnchor | null;
  readonly open: (menu: MenuAnchor) => void;
  readonly zone: string;
  readonly changeStart: (from: string) => void;
  readonly openTime: (field: "from" | "to", anchor: HTMLElement) => void;
  readonly timeKey: (field: "from" | "to", event: KeyboardEvent<HTMLInputElement>) => void;
  readonly timeZone?: string;
}

export function whenRows({
  draft,
  today,
  change,
  t,
  locale,
  menu,
  open,
  zone,
  changeStart,
  openTime,
  timeKey,
  timeZone,
}: WhenProps): EventFormRow[] {
  const endDay = endDayOf(draft);
  const date = (kind: "date" | "end", day: string) => ({
    kind: "slot" as const,
    label: t(kind === "date" ? "create.date" : "create.endDate"),
    popup: "dialog" as const,
    value: dayShort(day, locale, today.slice(0, 4)),
    expanded: menu?.kind === kind,
    onPress: (event: MouseEvent<HTMLButtonElement>) => open({ kind, anchor: event.currentTarget }),
  });
  const allDay = {
    kind: "switch" as const,
    label: t("create.allDay"),
    on: draft.allDay,
    onChange: (on: boolean) => change(toggleDraftAllDay(draft, on)),
  };
  const to = { kind: "word" as const, text: t("create.toWord") };
  if (draft.allDay) {
    return [{ id: "when", icon: "clock", items: [date("date", draft.day), to, date("end", endDay), allDay] }];
  }
  const minutes = endDay > draft.day ? draftTimes(draft, zone).minutes : undefined;
  return [
    {
      id: "when",
      icon: "clock",
      items: [
        date("date", draft.day),
        {
          kind: "time",
          label: t("create.from"),
          value: draft.from,
          onChange: changeStart,
          onPress: (event: MouseEvent<HTMLInputElement>) => openTime("from", event.currentTarget),
          onKeyDown: (event: KeyboardEvent<HTMLInputElement>) => timeKey("from", event),
          expanded: menu?.kind === "time" && menu.field === "from",
        },
      ],
    },
    {
      id: "end",
      items: [
        to,
        date("end", endDay),
        {
          kind: "time",
          label: t("create.to"),
          value: draft.to,
          onChange: (to) => change({ to, moveLength: undefined, laterEnd: undefined }),
          onPress: (event: MouseEvent<HTMLInputElement>) => openTime("to", event.currentTarget),
          onKeyDown: (event: KeyboardEvent<HTMLInputElement>) => timeKey("to", event),
          expanded: menu?.kind === "time" && menu.field === "to",
        },
        ...(timeZone
          ? [
              {
                kind: "slot" as const,
                label: t("create.timeZone"),
                popup: "dialog" as const,
                value: zoneName(timeZone),
                expanded: menu?.kind === "zone",
                onPress: (event: MouseEvent<HTMLButtonElement>) =>
                  open({ kind: "zone", anchor: event.currentTarget }),
              },
            ]
          : []),
        allDay,
      ],
    },
    ...(minutes === undefined
      ? []
      : [
          {
            id: "duration",
            items: [{ kind: "note" as const, text: elapsedWords(minutes, locale) }],
          },
        ]),
  ];
}

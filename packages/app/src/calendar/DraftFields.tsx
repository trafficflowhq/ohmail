import { useState, type MouseEvent } from "react";
import { RepeatMenu } from "./RepeatMenu.js";
import { repeatLine } from "./EventActionQuestion.js";
import { elapsedWords } from "./event-words.js";
import { DatePicker } from "./DatePicker.js";
import { EventForm, type CalendarTone, type EventFormProps, type EventFormRow } from "@ohmail/ui/calendar";
import { addDays, clockOf, dayShort, readQuickEntry, type CalendarRecord } from "@ohmail/app-logic/calendar";
import { useLocale, useText, useTimeZone, type Text } from "../text/index.js";
import { ShowAsMenu } from "./ShowAsMenu.js";
import { calendarRow, DraftCalendarMenu, type CalendarChooser } from "./DraftCalendarMenu.js";
import { ZoneMenu } from "./ZoneMenu.js";
import { useEditorRows, type EditorRows } from "./use-editor-rows.js";
import { zoneForCity, zoneName } from "./zone-names.js";
import { useDraftPlace } from "./DraftPlace.js";
import {
  draftTimes,
  endDayOf,
  moveDraftStart,
  pickDraftEnd,
  toggleDraftAllDay,
  type EventDraft,
} from "./event-draft.js";

interface Props {
  readonly draft: EventDraft;
  readonly repeatShapes?: readonly string[];
  readonly today: string;
  readonly calendar: CalendarRecord | undefined;
  readonly tone: CalendarTone;
  readonly chooser: CalendarChooser;
  readonly edit?: EditorRows;
  readonly proposedGuest?: { name: string; take: () => void };
  readonly fixedTime?: string;
  readonly ordinaryOnly?: boolean;
  readonly timeZone?: string;
  readonly placeSource?: string;
  readonly change: (edit: Partial<EventDraft>) => void;
  readonly submit?: EventFormProps["submit"];
  readonly cancel?: EventFormProps["cancel"];
}

function whenRows(
  { draft, today, change }: Pick<Props, "draft" | "today" | "change">,
  t: Text,
  locale: string,
  menu: MenuAnchor | null,
  open: (menu: MenuAnchor) => void,
  zone: string,
  changeStart: (from: string) => void,
  timeZone?: string,
): EventFormRow[] {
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
        },
        ...(timeZone
          ? [
              {
                kind: "slot" as const,
                label: t("create.timeZone"),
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

function notesRow(draft: EventDraft, change: Props["change"], t: Text): EventFormRow[] {
  return draft.notes === null
    ? []
    : [
        {
          id: "notes",
          icon: "note",
          items: [
            {
              kind: "notes",
              value: draft.notes,
              label: t("create.notes"),
              onChange: (notes) => change({ notes }),
            },
          ],
        },
      ];
}

function inviteeRows(rows: EventFormRow[], guest: Props["proposedGuest"], t: Text): EventFormRow[] {
  if (!guest) return rows;
  const slot = { kind: "take" as const, label: guest.name, value: guest.name, onPress: guest.take };
  return rows.length
    ? rows.map((row) => ({ ...row, items: [...row.items, slot] }))
    : [{ id: "invitees", icon: "people", items: [{ kind: "word", text: t("edit.invite") }, slot] }];
}

type MenuAnchor = { kind: "date" | "end" | "calendar" | "busy" | "zone" | "repeat"; anchor: HTMLElement };

function repeatRow(
  draft: EventDraft,
  t: Text,
  locale: string,
  expanded: boolean,
  openRepeat: (e: MouseEvent<HTMLButtonElement>) => void,
  timeZone?: string,
): EventFormRow | undefined {
  if (draft.repeat) {
    return {
      id: "repeat",
      icon: "repeat",
      items: [
        {
          kind: "slot",
          label: t("edit.repeatLabel"),
          value: repeatLine(draft.repeat, draft.day.replaceAll("-", ""), t, locale, draft.zone ?? timeZone),
          expanded,
          onPress: openRepeat,
        },
      ],
    };
  }
}

export function DraftFields({
  draft,
  today,
  calendar,
  tone,
  chooser,
  change,
  submit,
  cancel,
  fixedTime,
  ordinaryOnly,
  timeZone,
  edit,
  proposedGuest,
  repeatShapes,
  placeSource,
}: Props) {
  const t = useText("calendar");
  const locale = useLocale();
  const viewerZone = useTimeZone();
  const zone = draft.zone ?? viewerZone;
  const changeStart = (from: string) => change(moveDraftStart(draft, draft.day, from, zone));
  const [menu, setMenu] = useState<MenuAnchor | null>(null);
  const details = useEditorRows(draft, change, edit);
  const place = useDraftPlace(
    draft.place,
    (next) => change({ place: next }),
    placeSource,
    draft.zone ?? calendar?.timeZone,
  );
  const rows: EventFormRow[] = fixedTime
    ? [{ id: "when", icon: "clock", items: [{ kind: "word", text: fixedTime }] }]
    : whenRows({ draft, today, change }, t, locale, menu, setMenu, zone, changeStart, timeZone);
  const openRepeat = (event: MouseEvent<HTMLButtonElement>) =>
    setMenu({ kind: "repeat", anchor: event.currentTarget });
  const repeat = repeatRow(draft, t, locale, menu?.kind === "repeat", openRepeat, timeZone);
  if (repeat && !ordinaryOnly) rows.push(repeat);
  rows.push(...inviteeRows(details.beforePlace, proposedGuest, t), ...place.rows, ...details.afterPlace);
  rows.push(
    calendarRow(
      {
        calendar,
        tone,
        draft,
        change,
        ordinaryOnly,
        edit: !!edit,
        choose: chooser.choose ? (anchor) => setMenu({ kind: "calendar", anchor }) : undefined,
        showAs: (anchor) => setMenu({ kind: "busy", anchor }),
        active: menu?.kind,
      },
      t,
    ),
  );
  if (chooser.note && !chooser.choose)
    rows.push({ id: "calendar-note", items: [{ kind: "word", text: chooser.note }] });
  rows.push(...notesRow(draft, change, t));
  return (
    <>
      <EventForm
        rows={rows}
        adds={[
          ...details.adds,
          ...(!ordinaryOnly && !draft.repeat
            ? [{ id: "repeat", word: t("edit.repeatLabel"), icon: "repeat" as const, onPress: openRepeat }]
            : []),
          ...(draft.place === null
            ? [
                {
                  id: "place",
                  word: t("create.place"),
                  icon: "pin" as const,
                  onPress: () => {
                    change({ place: "" });
                    place.open?.();
                  },
                },
              ]
            : []),
          ...(draft.notes === null
            ? [
                {
                  id: "notes",
                  word: t("create.notes"),
                  icon: "note" as const,
                  onPress: () => change({ notes: "" }),
                },
              ]
            : []),
        ]}
        submit={submit}
        cancel={cancel}
      />
      {place.overlay}
      {details.menu}
      {menu && (
        <DraftMenus
          {...{ draft, today, calendar, chooser, change, menu, setMenu, timeZone, zone, repeatShapes }}
        />
      )}
    </>
  );
}

function DraftMenus({
  draft,
  today,
  calendar,
  chooser,
  change,
  menu,
  setMenu,
  timeZone,
  zone,
  repeatShapes,
}: Pick<Props, "repeatShapes" | "draft" | "today" | "calendar" | "chooser" | "change" | "timeZone"> & {
  zone: string;
  menu: MenuAnchor;
  setMenu: (menu: null) => void;
}) {
  const t = useText("calendar");
  const locale = useLocale();
  return (
    <>
      {(menu?.kind === "date" || menu?.kind === "end") && (
        <DatePicker
          locale={locale}
          today={today}
          value={menu.kind === "end" ? endDayOf(draft) : draft.day}
          anchor={menu.anchor}
          labels={{
            dialog: t(menu.kind === "end" ? "create.endDate" : "create.date"),
            prevMonth: t("mini.before"),
            nextMonth: t("mini.after"),
            today: t("today"),
          }}
          onPick={(day) => {
            if (menu.kind === "end") {
              const picked = pickDraftEnd(draft, day, zone);
              if (picked) change(picked);
            } else if (day !== draft.day) {
              change(moveDraftStart(draft, day, draft.from, zone));
            }
            setMenu(null);
          }}
          onClose={() => setMenu(null)}
        />
      )}
      {menu.kind === "repeat" && (
        <RepeatMenu
          {...{ draft, repeatShapes }}
          anchor={menu.anchor}
          choose={(repeat) => change({ repeat })}
          close={() => setMenu(null)}
        />
      )}
      {menu?.kind === "busy" && (
        <ShowAsMenu
          anchor={menu.anchor}
          busy={draft.busy}
          choose={(busy) => change({ busy })}
          close={() => setMenu(null)}
        />
      )}
      {menu?.kind === "zone" && timeZone && (
        <ZoneMenu
          anchor={menu.anchor}
          zone={timeZone}
          close={() => setMenu(null)}
          pick={(zone) => change({ zone, moveLength: undefined, laterEnd: undefined })}
        />
      )}
      {chooser.choose && menu.kind === "calendar" && (
        <DraftCalendarMenu
          anchor={menu.anchor}
          choices={chooser.choices}
          label={chooser.label}
          note={chooser.note}
          current={calendar?.id}
          choose={(id) => {
            setMenu(null);
            chooser.choose?.(id, menu.anchor);
          }}
          close={() => setMenu(null)}
        />
      )}
    </>
  );
}

export type NewEventDraft = EventDraft & { readonly typed?: true };
const DAY_MINUTES = 24 * 60;

export function readDraftEntry(written: NewEventDraft, today: string) {
  const read = written.typed && readQuickEntry(written.title, { today, zoneOf: zoneForCity });
  if (!read) return null;
  const day = read.day ?? written.day;
  const end = read.to ?? 0;
  const endDay = read.endDay ?? day;
  const draft: NewEventDraft = {
    ...written,
    title: read.title,
    day,
    ...((read.day || read.from !== undefined || read.zone || read.allDay !== undefined) && {
      moveLength: undefined,
      laterEnd: undefined,
    }),
    ...(read.from === undefined
      ? read.day && { endDay: read.endDay ?? null }
      : {
          from: clockOf(read.from),
          to: clockOf(end % DAY_MINUTES),
          endDay: end >= DAY_MINUTES ? addDays(endDay, Math.floor(end / DAY_MINUTES)) : (read.endDay ?? null),
        }),
    allDay: read.allDay ?? written.allDay,
    place: read.place ?? written.place,
    zone: read.zone ?? written.zone,
    alarms: read.alert === undefined ? written.alarms : [read.alert],
  };
  return { draft, marks: read.marks, guest: read.guest };
}

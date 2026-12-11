import { useState, type MouseEvent } from "react";
import { RepeatMenu } from "./RepeatMenu.js";
import { repeatLine } from "./EventActionQuestion.js";
import { endTimeEdit } from "./time-picker-options.js";
import { DatePicker } from "./DatePicker.js";
import { EventForm, type CalendarTone, type EventFormProps, type EventFormRow } from "@ohmail/ui/calendar";
import { addDays, clockOf, readQuickEntry, type CalendarRecord } from "@ohmail/app-logic/calendar";
import { useLocale, useText, useTimeZone, type Text } from "../text/index.js";
import { ShowAsMenu } from "./ShowAsMenu.js";
import { calendarRow, DraftCalendarMenu, type CalendarChooser } from "./DraftCalendarMenu.js";
import { ZoneMenu } from "./ZoneMenu.js";
import { useEditorRows, type EditorRows } from "./use-editor-rows.js";
import { zoneForCity } from "./zone-names.js";
import { useDraftPlace } from "./DraftPlace.js";
import { whenRows, type MenuAnchor } from "./when-rows.js";
import { TimePicker } from "./TimePicker.js";
import { timePickerHandlers } from "./time-picker-handlers.js";
import { draftTimes, endDayOf, moveDraftStart, pickDraftEnd, type EventDraft } from "./event-draft.js";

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
  const [menu, setMenu] = useState<MenuAnchor | null>(null);
  const { changeStart, openTime, timeKey } = timePickerHandlers(draft, zone, menu, setMenu, change);
  const details = useEditorRows(draft, change, edit);
  const place = useDraftPlace(
    draft.place,
    (next) => change({ place: next }),
    placeSource,
    draft.zone ?? calendar?.timeZone,
  );
  const rows: EventFormRow[] = fixedTime
    ? [{ id: "when", icon: "clock", items: [{ kind: "word", text: fixedTime }] }]
    : whenRows({
        draft,
        today,
        change,
        t,
        locale,
        menu,
        open: setMenu,
        zone,
        changeStart,
        openTime,
        timeKey,
        timeZone,
      });
  const openRepeat = (event: MouseEvent<HTMLButtonElement>) =>
    setMenu({ kind: "repeat", anchor: event.currentTarget });
  const repeat = repeatRow(draft, t, locale, menu?.kind === "repeat", openRepeat, timeZone);
  if (repeat && !ordinaryOnly) rows.push(repeat);
  rows.push(...inviteeRows(details.beforePlace, proposedGuest, t), ...place.rows, ...details.afterPlace);
  const inline = chooser.inline === true && menu?.kind === "calendar";
  const overlay = menu && (
    <DraftMenus
      {...{ draft, today, calendar, chooser, change, menu, setMenu, timeZone, zone, repeatShapes, inline }}
    />
  );
  rows.push({
    ...calendarRow(
      {
        calendar: chooser.selected ?? calendar,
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
    below: inline ? overlay : undefined,
  });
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
      {!inline && overlay}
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
  inline,
}: Pick<Props, "repeatShapes" | "draft" | "today" | "calendar" | "chooser" | "change" | "timeZone"> & {
  zone: string;
  inline: boolean;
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
      {menu.kind === "time" && (
        <TimePicker
          anchor={menu.anchor}
          value={menu.field === "from" ? draft.from : draft.to}
          end={menu.field === "to"}
          draft={draft}
          zone={zone}
          locale={locale}
          label={t(menu.field === "from" ? "create.from" : "create.to")}
          onPick={(value) => {
            if (menu.field === "from")
              change(
                moveDraftStart(
                  { ...draft, moveLength: draft.moveLength ?? draftTimes(draft, zone).minutes },
                  draft.day,
                  value,
                  zone,
                ),
              );
            else change(endTimeEdit(draft, value));
            menu.anchor.focus({ preventScroll: true });
            setMenu(null);
          }}
          onClose={() => setMenu(null)}
        />
      )}
      {chooser.choose && menu.kind === "calendar" && (
        <DraftCalendarMenu
          anchor={menu.anchor}
          choices={chooser.choices}
          label={chooser.label}
          note={chooser.note}
          inline={inline}
          current={chooser.selected?.id ?? calendar?.id}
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

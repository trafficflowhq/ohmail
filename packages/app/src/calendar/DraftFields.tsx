import { useLayoutEffect, useMemo, useRef, useState, type MouseEvent, type RefObject } from "react";
import { RepeatMenu } from "./RepeatMenu.js";
import { repeatLine } from "./EventActionQuestion.js";
import { endTimeEdit, pickerChoices } from "./time-picker-options.js";
import { DatePicker } from "./DatePicker.js";
import { EventForm, type CalendarTone, type EventFormProps, type EventFormRow } from "@ohmail/ui/calendar";
import type { CalendarRecord } from "@ohmail/app-logic/calendar";
import { useLocale, useText, useTimeZone, type Text } from "../text/index.js";
import { ShowAsMenu } from "./ShowAsMenu.js";
import { useFrame } from "../frame/commands.js";
import { calendarRow, DraftCalendarMenu, type CalendarChooser } from "./DraftCalendarMenu.js";
import { ZoneMenu } from "./ZoneMenu.js";
import { useEditorRows, type EditorRows } from "./use-editor-rows.js";
import { useDraftPlace } from "./DraftPlace.js";
import { whenRows, type MenuAnchor } from "./when-rows.js";
import { TimePicker, type TimePickerProps } from "./TimePicker.js";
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
  readonly fixedTime?: string;
  readonly ordinaryOnly?: boolean;
  /** Its days are listed one by one, or stand alone: no repeat is offered for them. */
  readonly repeatFixed?: boolean;
  readonly timeZone?: string;
  readonly placeSource?: string;
  readonly change: (edit: Partial<EventDraft>) => void;
  readonly submit?: EventFormProps["submit"];
  readonly cancel?: EventFormProps["cancel"];
}

function notesRow(
  draft: EventDraft,
  change: Props["change"],
  t: Text,
  field: RefObject<HTMLTextAreaElement | null>,
): EventFormRow[] {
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
              ref: field,
              onChange: (notes) => change({ notes }),
            },
          ],
        },
      ];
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

/**
 * A field revealed by its add button takes the focus once it has mounted, so the words typed next go into it and
 * not into the title. On the phone the place opens a sheet, which brings its field itself.
 */
function useFieldReveal(anchor: RefObject<HTMLInputElement | null>, phone: boolean) {
  const pending = useRef<"place" | "notes" | null>(null);
  const notesField = useRef<HTMLTextAreaElement>(null);
  useLayoutEffect(() => {
    const which = pending.current;
    if (which === null) return;
    pending.current = null;
    if (which === "notes") notesField.current?.focus();
    else if (!phone) anchor.current?.focus();
  });
  return {
    reveal: (which: "place" | "notes") => {
      pending.current = which;
    },
    notesField,
  };
}

/** What can still be added, in the order the filled rows have. */
const ADDED = ["repeat", "invitees", "call", "place", "alert", "notes"];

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
  repeatFixed,
  timeZone,
  edit,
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
  const phone = useFrame().plan.device === "phone";
  const { reveal, notesField } = useFieldReveal(place.anchor, phone);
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
  const repeat = !repeatFixed && repeatRow(draft, t, locale, menu?.kind === "repeat", openRepeat, timeZone);
  if (repeat) rows.push(repeat);
  rows.push(...details.beforePlace, ...place.rows, ...details.afterPlace);
  const overlay = menu && (
    <DraftMenus
      {...{ draft, today, calendar, chooser, change, menu, setMenu, timeZone, zone, repeatShapes }}
    />
  );
  rows.push(
    calendarRow(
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
  );
  if (chooser.note && !chooser.choose)
    rows.push({ id: "calendar-note", items: [{ kind: "word", text: chooser.note }] });
  rows.push(...notesRow(draft, change, t, notesField));
  const adds: NonNullable<EventFormProps["adds"]>[number][] = [
    ...details.adds,
    ...(!ordinaryOnly && !repeatFixed && !draft.repeat
      ? [{ id: "repeat", word: t("edit.repeatLabel"), icon: "repeat" as const, onPress: openRepeat }]
      : []),
    ...(draft.place === null
      ? [
          {
            id: "place",
            word: t("create.place"),
            icon: "pin" as const,
            onPress: () => {
              reveal("place");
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
            onPress: () => {
              reveal("notes");
              change({ notes: "" });
            },
          },
        ]
      : []),
  ].sort((a, b) => ADDED.indexOf(a.id) - ADDED.indexOf(b.id));
  return (
    <>
      <EventForm rows={rows} adds={adds} submit={submit} cancel={cancel} />
      {place.overlay}
      {details.menu}
      {overlay}
    </>
  );
}

/** An event's times: the end's say how long the event would be, and that it ends on another day. */
function DraftTimes({
  draft,
  zone,
  end,
  ...picker
}: Omit<TimePickerProps, "choices"> & { draft: EventDraft; zone: string; end: boolean }) {
  const locale = useLocale();
  const day = useText("day");
  const tomorrow = useText("calendar")("create.nextDay");
  const choices = useMemo(
    () => pickerChoices(draft, zone, end, locale, day, tomorrow),
    [draft, zone, end, locale, day, tomorrow],
  );
  return <TimePicker {...picker} choices={choices} />;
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
          label={t(menu.kind === "end" ? "create.endDate" : "create.date")}
          today={today}
          value={menu.kind === "end" ? endDayOf(draft) : draft.day}
          anchor={menu.anchor}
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
          {...{ draft, today, repeatShapes }}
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
        <DraftTimes
          anchor={menu.anchor}
          value={menu.field === "from" ? draft.from : draft.to}
          end={menu.field === "to"}
          draft={draft}
          zone={zone}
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

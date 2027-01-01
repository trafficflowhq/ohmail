import { addDays, clockOf, readQuickEntry } from "@ohmail/app-logic/calendar";
import type { EventDraft } from "./event-draft.js";
import { repeatOnDay } from "./repeat.js";
import { zoneForCity } from "./zone-names.js";

/** `typed` true: the title is read for the event's day, hour and place. False: the form has those, the title its guest. */
export type NewEventDraft = EventDraft & { readonly typed?: boolean };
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
    repeat: repeatOnDay(written.repeat, written.day, day),
    place: read.place ?? written.place,
    zone: read.zone ?? written.zone,
    alarms: read.alert === undefined ? written.alarms : [read.alert],
  };
  return { draft, marks: read.marks, guest: read.guest };
}

/** What the card shows of a draft: its fields, the words its title was read by, and the person a typed title names,
    who stays named also after the form has taken the hour over. */
export function entryOf(written: NewEventDraft, today: string) {
  const read = readDraftEntry(written, today);
  const guest = written.typed === undefined ? undefined : readQuickEntry(written.title, { today })?.guest;
  return { draft: read?.draft ?? written, marks: read?.marks, guest };
}

/** The draft once its fields are the form's: its title is no longer read for them. */
export const inForm = (draft: NewEventDraft): NewEventDraft =>
  draft.typed === undefined ? draft : { ...draft, typed: false };

const QUICK_FIELDS = new Set(["day", "endDay", "from", "to", "allDay", "place", "zone", "alarms", "repeat"]);

/** An edit of the form: a field the typed line names is the form's from then on, and a repeat follows the day. */
export function changedEntry(
  written: NewEventDraft,
  draft: NewEventDraft,
  edit: Partial<NewEventDraft>,
): NewEventDraft {
  if (!Object.keys(edit).some((key) => QUICK_FIELDS.has(key))) return { ...written, ...edit };
  const repeat = repeatOnDay(draft.repeat, draft.day, edit.day ?? draft.day);
  return { ...inForm(draft), repeat, ...edit };
}

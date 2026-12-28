import { clockOf, dayNumberOf, dayShort } from "@ohmail/app-logic/calendar";
import { draftTimes, type EventDraft } from "./event-draft.js";
import { elapsedShortWords } from "./event-words.js";
import type { Text } from "../text/index.js";

export const TIME_PICKER_STEP = 15;
const MINUTES = Array.from({ length: 1440 / TIME_PICKER_STEP }, (_, i) => i * TIME_PICKER_STEP);

/** One query shape for parsing and filtering: full-width ASCII folded once, then no spaces and a dotted meridian folded in. */
export function cleanTimeQuery(value: string): string {
  return value
    .replace(/[\uFF01-\uFF5E]+/gu, (run) => run.normalize("NFKC"))
    .toLowerCase()
    .replace(/\s+/g, "")
    .replace(
      /(\d)([ap]\.?m|uhr)\.?$/,
      (_: string, digit: string, suffix: string) =>
        digit + (suffix === "uhr" ? "" : suffix.replace(/\./g, "")),
    )
    .replace(/^(\d{1,2})(?:\.(\d{0,2})|:(\d{2}):00)([ap]m?)?$/, "$1:$2$3$4");
}

export function parseTimeInput(value: string): number | null {
  const input = cleanTimeQuery(value);
  if (!input) return null;
  const meridianMatch = /([ap])m?$/.exec(input);
  const meridian = meridianMatch?.[1];
  const bare = meridianMatch ? input.slice(0, -meridianMatch[0].length) : input;
  let hour: number;
  let minute: number;
  if (bare.includes(":")) {
    const parts = bare.split(":");
    if (parts.length !== 2 || !/^\d{1,2}$/.test(parts[0]!) || !/^\d{2}$/.test(parts[1]!)) return null;
    hour = Number(parts[0]);
    minute = Number(parts[1]);
  } else if (/^\d{3,4}$/.test(bare)) {
    hour = Number(bare.slice(0, -2));
    minute = Number(bare.slice(-2));
  } else if (/^\d{1,2}$/.test(bare)) {
    hour = Number(bare);
    minute = 0;
  } else return null;
  if (minute > 59) return null;
  if (meridian) {
    if (hour < 1 || hour > 12) return null;
    if (meridian === "p" && hour < 12) hour += 12;
    if (meridian === "a" && hour === 12) hour = 0;
  } else if (hour > 23) return null;
  return hour * 60 + minute;
}

export function clockValue(minutes: number): string {
  const value = ((minutes % 1440) + 1440) % 1440;
  return clockOf(value);
}

export interface TimeOption {
  readonly minutes: number;
  readonly dayOffset: 0 | 1;
}

export function endTimeOptions(start: number): TimeOption[] {
  return [
    ...MINUTES.filter((minutes) => minutes > start).map((minutes) => ({ minutes, dayOffset: 0 as const })),
    ...MINUTES.filter((minutes) => minutes < start).map((minutes) => ({ minutes, dayOffset: 1 as const })),
  ];
}

export function endTimeEdit(draft: EventDraft, to: string): Partial<EventDraft> {
  return {
    to,
    endDay: draft.endDay === draft.day ? null : draft.endDay,
    laterEnd: undefined,
    moveLength: undefined,
  };
}

/** A time offered, with what it would mean where that is worth saying (an event's length). */
export interface TimeChoice {
  readonly minutes: number;
  readonly label: string;
  readonly note?: string;
}

/** Every time of a day, for a clock that ends nothing. */
export const DAY_CHOICES: readonly TimeChoice[] = MINUTES.map((minutes) => ({
  minutes,
  label: clockOf(minutes),
}));

export function pickerChoices(
  draft: EventDraft,
  zone: string,
  end: boolean,
  locale: string,
  dayWords: Text,
  tomorrow: string,
) {
  const start = parseTimeInput(draft.from);
  const fixedDay = end && draft.endDay && draft.endDay > draft.day ? draft.endDay : null;
  const offset = fixedDay ? dayNumberOf(fixedDay)! - dayNumberOf(draft.day)! : 0;
  const slots =
    end && start !== null && !fixedDay
      ? endTimeOptions(start)
      : MINUTES.map((minutes) => ({ minutes, dayOffset: offset }));
  return slots.flatMap(({ minutes, dayOffset }) => {
    const label = clockOf(minutes);
    if (!end || start === null) return [{ minutes, label, note: "" }];
    const length = draftTimes({ ...draft, ...endTimeEdit(draft, clockValue(minutes)) }, zone).minutes;
    // A chosen end day makes a full day a real event; only the implicit rollover drops it.
    if (length === undefined || (length === 1440 && !fixedDay)) return [];
    const day = dayOffset === 1 ? tomorrow : dayOffset && fixedDay ? dayShort(fixedDay, locale) : "";
    const duration = elapsedShortWords(length, locale, dayWords);
    return [{ minutes, label, note: day ? `${day} · ${duration}` : duration }];
  });
}

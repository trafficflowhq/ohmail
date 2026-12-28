/**
 * THE ONE MONTH a day is chosen in: an event's day, the last day away, a letter's return, a letter sent later, a
 * search's first and last day. It knows calendar days ("2026-11-16") and nothing else, and reads no calendar: the
 * caller says today, the days that stand, and what a day would book. The calendar's own months share its parts.
 */
import { useState } from "react";
import {
  dayLong,
  firstOfMonth,
  monthName,
  monthOfDay,
  monthWeeks,
  readerZones,
  shiftMonth,
  weekdayNames,
  yearOf,
  type MonthDay,
} from "@ohmail/app-logic/calendar";
import { MiniMonth, type MiniMonthDay, type MiniMonthHead } from "@ohmail/ui/calendar";
import { useCalendarDevice } from "../calsettings/device.js";
import { useLocale, useText } from "../text/index.js";

/** What every small month says of a day; the picked day is said to be picked when it is today too. */
export const miniDay = (
  day: Pick<MonthDay, "id" | "day" | "today" | "outside">,
  picked: string | null,
  locale: string,
  thisYear: string,
): MiniMonthDay => ({
  id: day.id,
  number: String(day.day),
  label: dayLong(day.id, locale, thisYear),
  today: day.today,
  picked: day.id === picked,
  outside: day.outside,
});

/**
 * The month on screen: `home`'s, or the one browsed to from it. A month browsed to belongs to the place it was
 * browsed from (`from`), and holds a month a day of the range can stand in; where either moved, it is dropped.
 */
export function useBrowsedMonth(from: string, home: string, min?: string, max?: string) {
  const [browse, setBrowse] = useState<{ from: string; month: string } | null>(null);
  const valid =
    browse !== null &&
    browse.from === from &&
    (min === undefined || browse.month >= monthOfDay(min)) &&
    (max === undefined || browse.month <= monthOfDay(max));
  if (browse && !valid) setBrowse(null);
  const month = browse && valid ? browse.month : home;
  const step = (by: number) => () => setBrowse({ from, month: shiftMonth(month, by) });
  return { month, step };
}

/** A small month's head: its name, and the two ways on. */
export function useMonthHead(month: string, today: string, step: (by: number) => () => void): MiniMonthHead {
  const t = useText("dayPicker");
  const locale = useLocale();
  return {
    title: monthName(month, locale, yearOf(today)),
    hot: month === monthOfDay(today),
    before: { label: t("before"), onPress: step(-1) },
    after: { label: t("after"), onPress: step(1) },
  };
}

export interface MonthPickerProps {
  /** Today's day where the caller reckons it. */
  today: string;
  value: string | null;
  /** The first and the last day that can be picked; a month without one of them is not reached. */
  min?: string;
  max?: string;
  /** What a day would book, said after its name ("09:00"): asked for the days that can be picked only. */
  note?: (day: string) => string;
  onPick: (day: string) => void;
  /** The day the keys rest on, before any press: where the card books the day it shows, that is the day chosen. */
  onRest?: (day: string) => void;
  /** Left out: the keys go to its day as it opens. False where the month stands from the start. */
  takesKeys?: boolean;
}

export function MonthPicker({
  today,
  value,
  min,
  max,
  note,
  onPick,
  onRest,
  takesKeys = true,
}: MonthPickerProps) {
  const locale = useLocale();
  const weekStart = useCalendarDevice()?.settings.weekStart ?? 0;
  const at = value ?? today;
  const home = monthOfDay(min && at < min ? min : max && at > max ? max : at);
  const { month, step } = useBrowsedMonth(`${value}/${home}`, home, min, max);
  // A day outside the month shown is not said to be picked, even where its month holds the value.
  const picked = value !== null && monthOfDay(value) === month ? value : null;
  const head = useMonthHead(month, today, step);
  const { weeks } = monthWeeks({
    month,
    weekStart,
    today,
    picked,
    zone: "UTC",
    zones: readerZones(),
    weekNumbers: false,
    items: [],
    keyOf: () => "",
    open: null,
  });
  const off = (day: string) => (min !== undefined && day < min) || (max !== undefined && day > max);
  const days = weeks.flatMap((week) =>
    week.days.map((d) => {
      const day = miniDay(d, picked, locale, yearOf(today));
      if (off(d.id)) return { ...day, disabled: true };
      return note ? { ...day, label: `${day.label}, ${note(d.id)}` } : day;
    }),
  );
  return (
    <MiniMonth
      takesKeys={takesKeys}
      size="picker"
      head={{
        ...head,
        before: {
          ...head.before,
          onPress: min && firstOfMonth(month) <= min ? undefined : head.before.onPress,
        },
        after: { ...head.after, onPress: max && month >= monthOfDay(max) ? undefined : head.after.onPress },
      }}
      weekdays={weekdayNames(locale, weekStart, "narrow")}
      days={days}
      onDayPress={onPick}
      onDayRest={onRest}
    />
  );
}

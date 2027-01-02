import { useMemo } from "react";
import {
  addDays,
  dayLong,
  dayShort,
  firstOfMonth,
  monthName,
  monthOfDay,
  monthWeeks,
  readerZones,
  weekdayNames,
  weekStartOf,
  yearOf,
} from "@ohmail/app-logic/calendar";
import { MiniMonth } from "@ohmail/ui/calendar";
import { useLocale, useText, useTimeZone } from "../text/index.js";
import { NONE } from "../host/index.js";
import { useFrame } from "../frame/commands.js";
import { useCalendarDevice } from "../calsettings/device.js";
import { miniDay, useBrowsedMonth, useMonthHead } from "./MonthPicker.js";
import { miniDayActivity } from "../agenda/AgendaView.js";
import { useFaces, useSources } from "./where.js";
import type { CalendarEventFace } from "./faces.js";

const NO_MARKS: readonly CalendarEventFace[] = [];

/** The calendar's month: the shared month with what the calendar holds on its days, its weeks and the ways to them. */

export function CalendarMiniMonth({
  anchor,
  today,
  weekStart,
  weekNumbers,
  mode,
  visibleMonth,
  onPick,
  onMonth,
  onWeek,
}: {
  anchor: string;
  today: string;
  weekStart: number;
  weekNumbers?: boolean;
  mode: "rail" | "strip" | "picker";
  visibleMonth?: string;
  onPick: (day: string) => void;
  onMonth?: (day: string) => void;
  onWeek?: (day: string) => void;
}) {
  const t = useText("calendar");
  const st = useText("calsearch");
  const locale = useLocale();
  const zone = useTimeZone();
  const { host, route, plan } = useFrame();
  const baseMonth = visibleMonth ?? monthOfDay(anchor);
  const { month, step } = useBrowsedMonth(`${anchor}/${baseMonth}`, baseMonth);
  const head = useMonthHead(month, today, step);
  const start = weekStartOf(anchor, weekStart);
  const strip = mode === "strip";
  const count = strip ? 1 : 6;
  const first = strip ? start : weekStartOf(firstOfMonth(month), weekStart);
  const span = { first, last: addDays(first, count * 7 - 1) };
  const port = host.wires.calendar;
  const zones = readerZones();
  const marked = useCalendarMarks(port, span, today, zone, zones);
  const grid = useMemo(
    () =>
      monthWeeks({
        month,
        weekStart,
        today,
        picked: anchor,
        zone,
        zones,
        weekNumbers: weekNumbers ?? false,
        items: marked,
        keyOf: (event) => event.id,
        top: first,
        count,
        open: null,
      }),
    [month, weekStart, today, anchor, zone, zones, weekNumbers, marked, first, count],
  );
  const weekends = useCalendarDevice()?.settings.weekends ?? true;
  const weekdayVisible = (index: number) => !strip || weekends || (index + weekStart) % 7 < 5;
  const bands = route.place === "week" && !strip;
  const weeks = grid.weeks;
  const name = monthName(month, locale, yearOf(today));
  /* The strip's name says the same day the first week button opens, not a hidden weekend day. */
  const shownStart = strip && weeks.length > 0 ? entryOf(weeks, 0, weekdayVisible) : start;
  return (
    <MiniMonth
      size={strip ? "strip" : mode === "picker" && plan.device === "phone" ? "phone" : "rail"}
      label={strip ? t("weekOf", { date: dayShort(shownStart, locale, yearOf(today)) }) : name}
      head={strip ? undefined : { ...head, open: onMonth && { onPress: () => onMonth(firstOfMonth(month)) } }}
      weekdays={weekdayNames(locale, weekStart, "narrow").filter((_, index) => weekdayVisible(index))}
      days={weeks.flatMap((week) =>
        week.days.flatMap((d, index) => {
          if (!weekdayVisible(index)) return [];
          const activity = miniDayActivity(week, index, d.more, st);
          const run =
            mode === "rail"
              ? activity.pieces.find(
                  (piece) => piece.run && (piece.from < piece.to || piece.goesOnBefore || piece.goesOnAfter),
                )
              : undefined;
          return {
            ...miniDay(d, anchor, locale, yearOf(today)),
            weekend: mode !== "picker" && (weekStart + index) % 7 >= 5,
            outside: !strip && d.outside,
            busy: activity.busy,
            description: activity.description,
            run: run && { tone: run.item.tone, first: index === run.from, last: index === run.to },
            band:
              bands && week.id === start ? (index === 0 ? "start" : index === 6 ? "end" : "in") : undefined,
          };
        }),
      )}
      weekNumbers={
        weekNumbers
          ? weeks.map((week, row) =>
              week.number === null
                ? null
                : {
                    number: week.number.week,
                    label: t("weekNumber", { number: week.number.week }),
                    description: dayLong(entryOf(weeks, row, weekdayVisible), locale, yearOf(today)),
                  },
            )
          : undefined
      }
      onWeekPress={onWeek && ((row) => onWeek(entryOf(weeks, row, weekdayVisible)))}
      onDayPress={onPick}
    />
  );
}

/** Where a week press lands: the week's first day the strip shows, not a hidden weekend day. */
function entryOf(
  weeks: readonly { id: string; days: readonly { id: string }[] }[],
  row: number,
  visible: (index: number) => boolean,
): string {
  const week = weeks[row]!;
  const at = week.days.findIndex((_, index) => visible(index));
  return at < 0 ? week.id : week.days[at]!.id;
}

function useCalendarMarks(
  port: ReturnType<typeof useFrame>["host"]["wires"]["calendar"],
  span: { first: string; last: string },
  today: string,
  zone: string,
  zones: ReturnType<typeof readerZones>,
) {
  const sources = useSources(port);
  return useFaces(port, sources, port === NONE ? null : span, today, zone, zones)?.events ?? NO_MARKS;
}

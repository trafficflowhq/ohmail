import { useState } from "react";
import {
  addDays,
  dayLong,
  dayShort,
  firstOfMonth,
  monthName,
  monthOfDay,
  monthWeeks,
  readerZones,
  shiftMonth,
  weekdayNames,
  weekStartOf,
  yearOf,
} from "@ohmail/app-logic/calendar";
import { MiniMonth } from "@ohmail/ui/calendar";
import { useLocale, useText, useTimeZone } from "../text/index.js";
import { NONE } from "../host/index.js";
import { useFrame } from "../frame/commands.js";
import { useCalendarDevice } from "../calsettings/device.js";
import { useFaces, useSources } from "./where.js";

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
  const locale = useLocale();
  const zone = useTimeZone();
  const { host, route, plan } = useFrame();
  const [browse, setBrowse] = useState<{ anchor: string; month: string } | null>(null);
  const baseMonth = visibleMonth ?? monthOfDay(anchor);
  const position = `${anchor}/${baseMonth}`;
  // A month browsed to belongs to the place it was browsed from. Where the place moved, it is dropped.
  if (browse && browse.anchor !== position) setBrowse(null);
  const month = browse?.anchor === position ? browse.month : baseMonth;
  const first = weekStartOf(firstOfMonth(month), weekStart);
  const span = { first, last: addDays(first, 41) };
  const port = host.wires.calendar;
  const marked = useCalendarMarks(port, span, today, zone);
  const grid = monthWeeks({
    month,
    weekStart,
    today,
    picked: anchor,
    zone,
    zones: readerZones(),
    weekNumbers: weekNumbers ?? false,
    items: marked,
    keyOf: (event) => event.id,
    open: null,
  });
  const start = weekStartOf(anchor, weekStart);
  const strip = mode === "strip";
  const weekends = useCalendarDevice()?.settings.weekends ?? true;
  const weekdayVisible = (index: number) => !strip || weekends || (index + weekStart) % 7 < 5;
  const bands = route.place === "week" && !strip;
  const weeks = strip ? grid.weeks.filter((week) => week.id === start) : grid.weeks;
  const name = monthName(month, locale, yearOf(today));
  return (
    <MiniMonth
      size={strip ? "strip" : mode === "picker" && plan.device === "phone" ? "phone" : "rail"}
      label={strip ? t("weekOf", { date: dayShort(start, locale) }) : name}
      head={
        strip
          ? undefined
          : {
              title: name,
              hot: month === monthOfDay(today),
              before: {
                label: t("mini.before"),
                onPress: () => setBrowse({ anchor: position, month: shiftMonth(month, -1) }),
              },
              after: {
                label: t("mini.after"),
                onPress: () => setBrowse({ anchor: position, month: shiftMonth(month, 1) }),
              },
              open: onMonth && { onPress: () => onMonth(firstOfMonth(month)) },
            }
      }
      weekdays={weekdayNames(locale, weekStart, "narrow").filter((_, index) => weekdayVisible(index))}
      days={weeks.flatMap((week) =>
        week.days.flatMap((d, index) => {
          if (!weekdayVisible(index)) return [];
          const pieces = week.pieces.filter((piece) => piece.from <= index && index <= piece.to);
          const run =
            mode === "rail"
              ? pieces.find(
                  (piece) => piece.run && (piece.from < piece.to || piece.goesOnBefore || piece.goesOnAfter),
                )
              : undefined;
          return {
            id: d.id,
            number: String(d.day),
            label: dayLong(d.id, locale, yearOf(today)),
            today: d.today,
            weekend: mode !== "picker" && (weekStart + index) % 7 >= 5,
            picked: d.picked,
            outside: !strip && d.outside,
            busy: d.more > 0 || pieces.length > 0,
            run: run && { tone: run.item.tone, first: index === run.from, last: index === run.to },
            band:
              bands && week.id === start ? (index === 0 ? "start" : index === 6 ? "end" : "in") : undefined,
          };
        }),
      )}
      weekNumbers={
        weekNumbers
          ? weeks.map((week) =>
              week.number === null
                ? null
                : {
                    number: week.number.week,
                    label: t("weekNumber", { number: week.number.week }),
                  },
            )
          : undefined
      }
      onWeekPress={onWeek && ((row) => onWeek(entryOf(weeks, row, weekdayVisible)))}
      onDayPress={onPick}
      takesKeys={mode === "picker"}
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
) {
  const sources = useSources(port);
  return useFaces(port, sources, port === NONE ? null : span, today, zone, readerZones())?.events ?? [];
}

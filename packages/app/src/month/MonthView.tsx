/**
 * THE MONTH: six weeks from the week of the picked day's month (or from the week the run was scrolled to).
 * A press on a date opens its Day, on a cell picks the day (on the picked one, opens it), on +N opens the
 * Day, on a line opens the event. On a phone, a date opens its agenda under a compact month.
 */
import { ZoneNotice } from "../calendar/ZoneNotice.js";
import { useMemo } from "react";
import { Button } from "@ohmail/ui/base";
import { EventChip, MiniMonth, MonthGrid, type MonthGridWeek } from "@ohmail/ui/calendar";
import {
  addDays,
  clockTime,
  dayAndMonth,
  dayLong,
  dayShort,
  daySpanOf,
  monthOfDay,
  monthWeeks,
  shiftMonth,
  firstOfMonth,
  weekdayNames,
  yearOf,
  type HeldEdge,
  type RangeActs,
  type RangeInput,
  type MonthWeek,
  type ViewEvent,
} from "@ohmail/app-logic/calendar";
import type { CalendarEventDrag, CalendarViewProps } from "../calendar/view.js";
import { useCalendarMenu } from "../calendar/event-menu-trigger.js";
import { monthSelection } from "./month-selection.js";
import { offLabel, spokenRun } from "./spoken-run.js";
import { useCalendarSwipe } from "../calendar/use-calendar-swipe.js";
import { HeldNotice } from "../calendar/HeldNotice.js";
import { useLocale, useText, type Text } from "../text/index.js";
import type { MonthRun } from "./use-month-run.js";
import { PickedDay } from "./MonthDayAgenda.js";
import "./month.css";

export interface MonthViewProps {
  readonly input: RangeInput;
  readonly acts: RangeActs;
  readonly edge: HeldEdge;
  readonly onDrag?: CalendarEventDrag;
  readonly createDay?: (day: string) => void;
  readonly pickedDay?: string;
  readonly onCloseDay?: () => void;
  readonly onSlot?: CalendarViewProps["onSlot"];
  readonly selection?: CalendarViewProps["monthSelection"];
  /** The week the run was scrolled to, where it was. */
  readonly top?: string | null;
  readonly run?: MonthRun | null;
}

const keyOf = (e: ViewEvent): string => e.id;

/**
 * A day's own timed line, said for the ear: its time and title, then the day it stands on — the cells'
 * numbers are separate buttons, so without the day a line names no date. The cancellation comes last.
 */
const spokenLine = (
  piece: { readonly item: ViewEvent; readonly startMinute: number | null },
  day: string,
  t: ReturnType<typeof useText>,
  locale: string,
  thisYear: string,
): string | undefined => {
  if (piece.startMinute === null) return piece.item.state === "off" ? offLabel(piece, t, locale) : undefined;
  const said = `${clockTime(piece.startMinute, locale)} ${piece.item.title}, ${dayLong(day, locale, thisYear)}`;
  return piece.item.state === "off" ? `${said}, ${t("edit.cancelled")}` : said;
};

export function MonthView({
  input,
  acts,
  edge,
  run,
  top: at,
  onDrag,
  onSlot,
  selection,
  createDay,
  pickedDay,
  onCloseDay,
}: MonthViewProps) {
  const t = useText("month");
  const phone = input.device === "phone";
  const picked = pickedDay ?? input.anchor;
  const pick = (day: string) => {
    if (day === picked) acts.view("day", day);
    else acts.pick(day);
  };
  const month = monthOfDay(input.anchor);
  const visibleMonth = run?.month ?? month;
  const top = run?.first ?? at;
  const count = run?.count;
  const grid = useMemo(
    () =>
      monthWeeks({
        month: visibleMonth,
        weekStart: input.weekStart,
        today: input.today,
        picked,
        zone: input.zone,
        zones: input.zones,
        weekNumbers: input.weekNumbers,
        items: input.events,
        compact: phone,
        keyOf,
        open: input.open,
        top,
        count,
      }),
    [
      visibleMonth,
      input.weekStart,
      input.today,
      picked,
      input.zone,
      input.zones,
      input.weekNumbers,
      input.events,
      phone,
      input.open,
      top,
      count,
    ],
  );
  const swipe = useCalendarSwipe((n) => {
    const day = firstOfMonth(shiftMonth(visibleMonth, n));
    if (pickedDay) acts.pick(day);
    else {
      run?.jump(day);
      acts.view("month", day);
    }
  });
  // The buffer past the last visible day already covers what a "later" press would read; drop that offer.
  const noticeEdge: HeldEdge =
    run && edge.later !== null && edge.later >= run.visibleLast ? { ...edge, later: null } : edge;
  const notice = (
    <>
      <HeldNotice
        edge={noticeEdge}
        first={run?.visibleFirst ?? grid.weeks[0]!.id}
        last={run?.visibleLast ?? addDays(grid.weeks.at(-1)!.id, 6)}
        today={input.today}
        className="cal-mo-note"
      />
      <ZoneNotice events={input.events} />
    </>
  );

  if (phone && pickedDay)
    return (
      <div className="cal-mo" data-device="phone">
        {notice}
        <div className="cal-mo-pick" {...swipe}>
          <PhoneMonth {...{ input, acts, grid, onSlot, selection }} onDayPress={pick} />
        </div>
        <Button kind="quiet" size="s" icon="back" onPress={onCloseDay}>
          {t("back")}
        </Button>
        <PickedDay input={{ ...input, anchor: picked }} acts={acts} onDrag={onDrag} />
      </div>
    );
  return (
    <div className="cal-mo" data-device={input.device}>
      {notice}
      <div className="cal-mo-grid" {...(phone ? swipe : undefined)}>
        <GridMonth
          {...{ input, acts, grid, run, onDrag, onSlot, selection }}
          onCellPress={phone ? acts.pick : (createDay ?? pick)}
        />
      </div>
    </div>
  );
}

type Grid = ReturnType<typeof monthWeeks<ViewEvent>>;

/** The phone's month: small, a day with something bold. */
function PhoneMonth({
  input,
  acts,
  grid,
  onSlot,
  selection,
  onDayPress,
}: {
  input: RangeInput;
  acts: RangeActs;
  grid: Grid;
  onSlot: CalendarViewProps["onSlot"];
  selection: CalendarViewProps["monthSelection"];
  onDayPress: (day: string) => void;
}) {
  const t = useText("month");
  const locale = useLocale();
  const thisYear = yearOf(input.today);
  return (
    <MiniMonth
      size="phone"
      compactDays
      onDayPointerDown={onSlot}
      weekdays={weekdayNames(locale, input.weekStart, "narrow")}
      days={grid.weeks.flatMap((week) =>
        week.days.map((d, index) => ({
          id: d.id,
          number: String(d.day),
          label: dayLong(d.id, locale, thisYear),
          today: d.today,
          weekend: (input.weekStart + index) % 7 >= 5,
          picked: d.picked,
          outside: d.outside,
          run:
            selection && d.id >= selection.first && d.id <= selection.last
              ? {
                  tone: selection.tone ?? "neutral",
                  first: d.id === selection.first || index === 0,
                  last: d.id === selection.last || index === 6,
                }
              : undefined,
          busy: week.pieces.some((piece) => piece.from <= index && index <= piece.to) || d.more > 0,
          marks: [
            ...new Set(
              week.pieces
                .filter((piece) => piece.from <= index && index <= piece.to)
                .map((piece) => piece.item.tone),
            ),
          ].slice(0, 3),
        })),
      )}
      weekNumbers={input.weekNumbers ? grid.weeks.map((w) => monthWeekNumber(w.number, t)) : undefined}
      onDayPress={onDayPress}
      onWeekPress={(row) => acts.view("week", grid.weeks[row]!.id)}
    />
  );
}

function monthWeekNumber(number: MonthWeek<ViewEvent>["number"], t: Text) {
  return number ? { number: number.week, label: t("weekLabel", { number: number.week }) } : null;
}

/** The desktop's weeks: runs across the week, timed lines on their day, +N. */
type GridMonthProps = {
  input: RangeInput;
  acts: RangeActs;
  grid: Grid;
  run?: MonthRun | null;
  onDrag: CalendarEventDrag | undefined;
  onSlot: CalendarViewProps["onSlot"];
  selection: CalendarViewProps["monthSelection"];
  onCellPress: (day: string) => void;
};
function GridMonth(props: GridMonthProps) {
  const { input, acts, grid, run, onDrag, onSlot, selection, onCellPress } = props;

  const phone = input.device === "phone";
  const openDay = (id: string) => (phone ? acts.pick(id) : acts.view("day", id));
  const context = useCalendarMenu();
  const t = useText("month");
  const calendar = useText("calendar");
  const locale = useLocale();
  const thisYear = yearOf(input.today);
  const weeks: MonthGridWeek[] = grid.weeks.map((w, index) => ({
    id: w.id,
    at: run ? run.start + index : undefined,
    weekNumber: monthWeekNumber(w.number, t) ?? undefined,
    preview: selection && monthSelection(w, selection, locale, thisYear),
    children: w.pieces
      .filter((p) => p.run)
      .map((p) => (
        <EventChip
          key={p.key}
          size="line"
          compact={phone}
          run
          time={p.startMinute === null ? undefined : clockTime(p.startMinute, locale)}
          title={p.item.title}
          label={spokenRun(p, daySpanOf(p.item, input.zone, input.zones), calendar, locale, thisYear)}
          recordId={p.item.ref.event}
          saveMark={p.item.status?.mark}
          saving={!!p.item.status && !p.item.status.confirmed && !p.item.status.failed}
          tone={p.item.tone}
          state={p.item.state === "plain" ? undefined : p.item.state}
          open={p.key === input.open}
          waits={p.item.waits}
          viewOnly={p.item.viewOnly}
          dayEdges={
            onDrag &&
            (input.open === null || input.open === p.item.id) &&
            (p.item.start.kind === "date" || ("timeEditable" in p.item && p.item.timeEditable === true)) &&
            !p.item.viewOnly
              ? {
                  start: p.goesOnBefore ? undefined : calendar("actions.resizeStart"),
                  end: p.goesOnAfter ? undefined : calendar("actions.resizeEnd"),
                }
              : undefined
          }
          style={{ gridColumn: `${p.from + 1} / ${p.to + 2}`, gridRow: p.row + 2 }}
          onPress={() => acts.event(p.item)}
          {...context.eventProps<HTMLButtonElement>(p.item)}
          onPointerDown={onDrag ? (event) => onDrag(p.item.id, event) : undefined}
        />
      )),
    days: w.days.map((d, i) => ({
      id: d.id,
      number: !phone && d.day === 1 ? dayAndMonth(d.id, locale) : String(d.day),
      label: (!phone && d.day === 1 ? dayShort : dayLong)(d.id, locale, thisYear),
      today: d.today,
      picked: d.picked,
      outside: d.outside,
      weekend: (input.weekStart + i) % 7 >= 5,
      lines: w.pieces
        .filter((p) => !p.run && p.from === i)
        .map((p) => {
          const time = clockTime(p.startMinute ?? 0, locale);
          return (
            <EventChip
              key={p.key}
              size="line"
              compact={phone}
              title={p.item.title}
              label={spokenLine(p, d.id, calendar, locale, thisYear)}
              recordId={p.item.ref.event}
              saveMark={p.item.status?.mark}
              saving={!!p.item.status && !p.item.status.confirmed && !p.item.status.failed}
              time={time}
              tone={p.item.tone}
              state={p.item.state === "plain" ? undefined : p.item.state}
              open={p.key === input.open}
              waits={p.item.waits}
              viewOnly={p.item.viewOnly}
              style={{ gridColumn: i + 1, gridRow: p.row + 2 }}
              onPress={() => acts.event(p.item)}
              {...context.eventProps<HTMLButtonElement>(p.item)}
              onPointerDown={onDrag ? (event) => onDrag(p.item.id, event) : undefined}
            />
          );
        }),
      more:
        d.more > 0
          ? {
              text: t("more", { count: d.more }),
              label: t(phone ? "moreAgenda" : "moreLabel", {
                count: d.more,
                day: dayLong(d.id, locale, thisYear),
              }),
            }
          : undefined,
    })),
  }));
  return (
    <MonthGrid
      compact={phone}
      weekdays={weekdayNames(locale, input.weekStart, phone ? "narrow" : "short")}
      weeks={weeks}
      run={run ? { rowHeight: run.rowHeight, height: run.height } : undefined}
      scrollLabel={run ? t("title") : undefined}
      scrollRef={run?.scrollRef}
      onScroll={run?.onScroll}
      onDateMenu={context.date}
      onDayPress={openDay}
      onCellPointerDown={onSlot}
      onCellPress={onCellPress}
      onMorePress={openDay}
      onWeekPress={(id) => acts.view("week", id)}
    />
  );
}

/**
 * THE WEEK: seven days of hours, the lane of whole days above them, now on today. Where each event stands is the
 * grid's rule (`@ohmail/app-logic/calendar`), read on the reader's clock; the view hands the kit's chips their places
 * and opens an event through the frame's named command. On a phone's narrow width the week is the picked day's hours,
 * under the head's strip of the week's dates, so it draws no day head of its own.
 */
import { allDayLabel, timedLabel } from "../calendar/chip-label.js";
import { ZoneNotice } from "../calendar/ZoneNotice.js";
import { useMemo } from "react";
import {
  AllDayRow,
  EventChip,
  OutOfSightCapsule,
  TimeGrid,
  dayColumn,
  type TimeGridDay as KitDay,
} from "@ohmail/ui/calendar";
import { RefusalLine } from "@ohmail/ui/base";
import {
  blockChip,
  clockOf,
  dayHead,
  monthName,
  monthOfDay,
  hourLabels,
  otherHourLabels,
  isoOfDay,
  pillChip,
  sameDay,
  sightOf,
  useHoursScroller,
  useTimeGrid,
  weekDays,
  weekdayOfDay,
  type PlainDate,
  type TimeGridDay,
  type TimeGridModel,
} from "@ohmail/app-logic/calendar";
import { freeHours, pillDescription, withRoom } from "../day/DayView.js";
import { useCalendarMenu } from "../calendar/event-menu-trigger.js";
import { timedResizeProps } from "../calendar/view.js";
import type {
  CalendarEventView,
  CalendarView,
  CalendarViewProps,
  CalendarViewSettings,
} from "../calendar/view.js";
import type { LayoutPlan } from "../frame/contract.js";
import { useCalendarSwipe } from "../calendar/use-calendar-swipe.js";
import { useLocale, useText } from "../text/index.js";
import "./week.css";

/** The days the week shows: seven from the week's first day. */
export function weekSpan(anchor: PlainDate, settings: CalendarViewSettings): readonly PlainDate[] {
  const days = weekDays(anchor, settings.weekStart);
  return settings.weekends === false ? days.filter((day) => weekdayOfDay(day) < 5) : days;
}

/** On a phone's narrow width the week shows the picked day's hours alone; the unfolded phone's hinge falls after its fourth day. */
export function weekLayout(
  plan: LayoutPlan,
  panel: boolean,
): { one: boolean; crease: number; dense: boolean } {
  const one = plan.device === "phone" && plan.size === "compact";
  return {
    one,
    crease:
      !one && plan.device === "fold" && (plan.book || plan.pointer === "coarse") && plan.columns === 2
        ? 3
        : 0,
    dense: !one && (plan.device !== "desktop" || panel),
  };
}

/** The unknown-zone line of the week: it counts the events the days place, not everything handed in. */
function WeekZoneNotice({
  model,
  events,
}: {
  model: TimeGridModel<CalendarEventView>;
  events: readonly CalendarEventView[];
}) {
  const drawn = useMemo(
    () =>
      events.some((e) => e.zoneUnknown)
        ? [...model.days.flatMap((d) => d.blocks.map((b) => b.item)), ...model.lane.pills.map((p) => p.item)]
        : [],
    [model, events],
  );
  return <ZoneNotice events={drawn} pending={events.filter((e) => e.zonePending).length} />;
}

export function WeekView(props: CalendarViewProps) {
  const t = useText("week");
  const locale = useLocale();
  const swipe = useCalendarSwipe(props.stepDay);
  const { anchor, settings, plan, clock, openId } = props;
  const all = useMemo(() => weekSpan(anchor, settings), [anchor, settings]);
  const { one, crease, dense } = weekLayout(plan, props.panel);
  const days = useMemo(() => (one ? [anchor] : all), [one, all, anchor]);
  const hours = useHoursScroller({
    hours: settings.hours,
    hourDefault: plan.device === "phone" ? 56 : 60,
    fixedHourHeight: props.fixedHourHeight,
    room: plan,
    focusMinute: props.cursor,
    spanKey: isoOfDay(days[0]!),
    temporarySpan: props.temporaryHours,
    openId,
    revealOpen: props.revealOpen,
    sight: (view) => sightOf(model.days, view, model.limits.shortest),
    openTop: () => model.days.flatMap((d) => d.blocks).find((b) => b.item.id === openId)?.top ?? null,
  });
  const model = useTimeGrid({
    events: props.events,
    hiddenBusy: props.hiddenBusy,
    days,
    zone: clock.zone,
    zones: clock.zones,
    nowMs: clock.nowMs,
    hourPx: hours.hourPx,
    inView: hours.inView,
    picked: anchor,
    free: one,
  });

  const calendar = useText("calendar");
  const dayWords = useText("day");
  // The second clock reads a day the week shows: hidden weekends must not take the anchor's offset.
  const secondDay = days.find((day) => sameDay(day, anchor)) ?? days[0]!;
  const context = useCalendarMenu();
  const slot = context.slot;
  const kitDays: KitDay[] = model.days.map((d) => {
    const head = dayHead(d.day, locale);
    return {
      ...head,
      monthAndYear: monthName(monthOfDay(d.id), locale, null),
      id: d.id,
      today: d.today,
      weekend: weekdayOfDay(d.day) >= 5,
      cursor: dayCursor(d.id, d.day, slot, props.cursor, anchor),
      picked: d.picked,
      above: capsule(d, "above", hours.show, t, calendar, locale, head.label),
      below: capsule(d, "below", hours.show, t, calendar, locale, head.label),
      free: d.free.map((gap) => ({
        minutes: gap.at,
        text: dayWords("free", { length: freeHours(dayWords, gap.minutes) }),
      })),
      children: d.blocks.map((b) => (
        <EventChip
          key={b.item.id}
          size="block"
          {...blockChip(b, b.item.id === openId)}
          dense={dense}
          label={timedLabel(b, t, calendar, locale)}
          onPress={() => props.onOpen(b.item.ref)}
          {...context.eventProps<HTMLButtonElement>(b.item)}
          {...timedResizeProps(props, b, {
            start: calendar("actions.resizeTimeStart"),
            end: calendar("actions.resizeTimeEnd"),
          })}
        />
      )),
    };
  });

  const lane = weekPills(model.lane.pills, crease, props, t, calendar, context.eventProps, locale);

  return (
    <section className="cw-week" aria-label={t("hours")}>
      <WeekZoneNotice model={model} events={props.events} />
      {props.capped ? <RefusalLine>{t("capped")}</RefusalLine> : null}
      <TimeGrid
        days={kitDays}
        heads={!one}
        allDay={
          <AllDayRow label={t("allDay")} targets={kitDays.map((day) => day.id)} crease={crease}>
            {lane}
          </AllDayRow>
        }
        {...(props.dragPreview ? { dragPreview: props.dragPreview } : {})}
        firstHour={0}
        hourLabels={hourLabels(0, 24)}
        secondAxis={
          settings.secondZone
            ? {
                label: settings.secondZone,
                hours: otherHourLabels(secondDay, clock.zone, settings.secondZone, clock.zones),
              }
            : undefined
        }
        hourHeight={hours.hourPx}
        now={
          model.now === null ? undefined : { minutes: model.now.minutes, label: clockOf(model.now.minutes) }
        }
        dense={dense}
        crease={crease}
        onDayPress={(id) => {
          const day = model.days.find((m) => m.id === id)?.day;
          if (day !== undefined) props.onDay(day);
        }}
        onDayContextMenu={context.time}
        onDayMenuKey={context.timeKey}
        onDayPointerDown={props.onSlot}
        scrollRoomForSheet={props.revealOpen && plan.device === "phone"}
        scrollRef={hours.ref}
        scrollGestures={swipe}
        onScroll={hours.onScroll}
      />
    </section>
  );
}

/** Where a day's cursor marks its hours: a picked slot first, else the frame's cursor on the anchor's day. */
function dayCursor(
  id: string,
  day: PlainDate,
  slot: ReturnType<typeof useCalendarMenu>["slot"],
  cursor: number | null | undefined,
  anchor: PlainDate,
): { minutes: number; length: number } | undefined {
  if (slot !== null && slot.day === id) return { minutes: slot.from, length: slot.to - slot.from };
  if (cursor != null && sameDay(day, anchor)) return { minutes: cursor, length: 60 };
  return undefined;
}

function capsule(
  d: TimeGridDay<CalendarEventView>,
  side: "above" | "below",
  show: ReturnType<typeof useHoursScroller>["show"],
  t: ReturnType<typeof useText>,
  calendar: ReturnType<typeof useText>,
  locale: string,
  dayLabel: string,
) {
  const list = side === "above" ? d.above : d.below;
  const nearest = list.length > 0 ? d.blocks.find((b) => b.item.id === list[0]!.item.id) : undefined;
  return nearest === undefined ? null : (
    <OutOfSightCapsule
      side={side}
      items={list.map((s) =>
        s.item.tone === null
          ? { kind: "outlined" as const }
          : { kind: "calendar" as const, tone: s.item.tone },
      )}
      label={`${dayLabel} · ${t(side, { count: list.length })}`}
      description={withRoom(timedLabel(nearest, t, calendar, locale), nearest.item)}
      onPress={() => show(nearest.top, side)}
    />
  );
}

function weekPills(
  pills: ReturnType<typeof useTimeGrid<CalendarEventView>>["lane"]["pills"],
  crease: number,
  props: CalendarViewProps,
  t: ReturnType<typeof useText>,
  calendar: ReturnType<typeof useText>,
  contextChip: ReturnType<typeof useCalendarMenu>["eventProps"],
  locale: string,
) {
  return pills.map((p) => {
    const chip = pillChip(p, p.item.id === props.openId);
    return (
      <EventChip
        key={p.item.id}
        size="pill"
        {...chip}
        description={pillDescription(p.item, props, calendar, locale)}
        dayEdges={
          props.onDrag &&
          (props.openId === null || props.openId === p.item.id || p.item.state === "draft") &&
          !p.item.viewOnly
            ? {
                start: p.before ? undefined : calendar("actions.resizeStart"),
                end: p.after ? undefined : calendar("actions.resizeEnd"),
              }
            : undefined
        }
        label={allDayLabel(p.item, t, calendar)}
        style={{
          gridColumn: `${dayColumn(chip.first, crease)} / ${dayColumn(chip.last, crease) + 1}`,
          gridRow: chip.row + 1,
        }}
        onPress={() => props.onOpen(p.item.ref)}
        {...contextChip<HTMLButtonElement>(p.item)}
        onPointerDown={props.onDrag ? (event) => props.onDrag?.(p.item.id, event) : undefined}
      />
    );
  });
}

export const weekView: CalendarView = {
  View: WeekView,
  span: (anchor, settings) => weekSpan(anchor, settings),
};

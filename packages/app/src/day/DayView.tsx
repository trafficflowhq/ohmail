/**
 * THE DAY: one day's hours, the lane of its whole days above them, now on today, and between two events an hour or
 * more apart the free stretch printed. It has no day head: the calendar's head says the day. What lies out of sight
 * above or below says its time and its title. Where each event stands is the grid's rule, read on the reader's clock.
 */
import { allDayLabel, segmentClock, timedLabel, withState } from "../calendar/chip-label.js";
import { ZoneNotice } from "../calendar/ZoneNotice.js";
import {
  AllDayRow,
  EventChip,
  OutOfSightCapsule,
  TimeGrid,
  type TimeGridDay as KitDay,
} from "@ohmail/ui/calendar";
import { RefusalLine } from "@ohmail/ui/base";
import {
  blockChip,
  clockOf,
  dayHead,
  dayOfIso,
  daySpanOf,
  hourLabels,
  otherHourLabels,
  isoOfDay,
  pillChip,
  sightOf,
  useHoursScroller,
  useTimeGrid,
  weekdayOfDay,
  type PlainDate,
  type Segment,
  type TimeGridDay,
} from "@ohmail/app-logic/calendar";
import { useCalendarMenu } from "../calendar/event-menu-trigger.js";
import { timedResizeProps } from "../calendar/view.js";
import type { CalendarEventView, CalendarView, CalendarViewProps } from "../calendar/view.js";
import { useCalendarSwipe } from "../calendar/use-calendar-swipe.js";
import { useLocale, useText } from "../text/index.js";
import "./day.css";

/** The day shows its anchor alone. */
export const daySpan = (anchor: PlainDate): readonly PlainDate[] => [anchor];

/** The height of the phone's line of earlier or later appointments (`.oh-tg-edge` in the grid's sheet). */
const EDGE_LINE_PX = 34;

export function DayView(props: CalendarViewProps) {
  const t = useText("day");
  const locale = useLocale();
  const swipe = useCalendarSwipe(props.stepDay);
  const { anchor, settings, plan, clock, openId } = props;
  const days = daySpan(anchor);
  const hours = useHoursScroller({
    hours: settings.hours,
    hourDefault: plan.device === "phone" ? 56 : 60,
    fixedHourHeight: props.fixedHourHeight,
    room: plan,
    fitBehindDock: plan.device === "phone",
    focusMinute: props.cursor,
    edgePx: plan.device === "phone" ? EDGE_LINE_PX : 0,
    spanKey: isoOfDay(anchor),
    temporarySpan: props.temporaryHours,
    openId,
    revealOpen: props.revealOpen,
    sight: (view) => sightOf(model.days, view, model.limits.shortest, edgeMinutes),
    openTop: () => model.days[0]!.blocks.find((b) => b.item.id === openId)?.top ?? null,
  });
  // On the phone what is out of sight is named on a line of its own, over the hours at that edge.
  const edgeMinutes = plan.device === "phone" ? (EDGE_LINE_PX / hours.hourPx) * 60 : 0;
  const model = useTimeGrid({
    events: props.events,
    hiddenBusy: props.hiddenBusy,
    days,
    zone: clock.zone,
    zones: clock.zones,
    nowMs: clock.nowMs,
    hourPx: hours.hourPx,
    inView: hours.inView,
    edgeMinutes,
    picked: null,
    free: true,
  });
  const open = (e: CalendarEventView): void => props.onOpen(e.ref);
  const said = (s: Segment<CalendarEventView>): string => `${segmentClock(s.from)} ${s.item.title}`;
  const freeText = (minutes: number) => t("free", { length: freeHours(t, minutes) });

  const calendar = useText("calendar");
  const context = useCalendarMenu();
  const slot = context.slot;
  const kitDays: KitDay[] = model.days.map((d) => ({
    ...dayHead(d.day, locale),
    id: d.id,
    today: d.today,
    weekend: weekdayOfDay(d.day) >= 5,
    cursor:
      slot?.day === d.id
        ? { minutes: slot.from, length: slot.to - slot.from }
        : props.cursor != null
          ? { minutes: props.cursor, length: 60 }
          : undefined,
    above: outOfSight(d, "above", t, calendar, said, hours.show),
    below: outOfSight(d, "below", t, calendar, said, hours.show),
    free: d.free.map((f) => ({ minutes: f.at, text: freeText(f.minutes) })),
    children: d.blocks.map((b) => (
      <EventChip
        key={b.item.id}
        size="block"
        {...blockChip(b, b.item.id === openId)}
        label={timedLabel(b, t, calendar, locale)}
        onPress={() => {
          if (plan.device === "phone" && b.item.id !== openId) hours.keepOnOpen(b.item.id);
          open(b.item);
        }}
        {...context.eventProps<HTMLButtonElement>(b.item)}
        {...timedResizeProps(props, b, {
          start: calendar("actions.resizeTimeStart"),
          end: calendar("actions.resizeTimeEnd"),
        })}
      />
    )),
  }));

  const lane = dayPills(model.lane.pills, props, t, calendar, context.eventProps, locale);

  return (
    <section className="cd-day" aria-label={t("hours")}>
      <ZoneNotice events={props.events} />
      {props.capped ? <RefusalLine>{t("capped")}</RefusalLine> : null}
      <TimeGrid
        days={kitDays}
        heads={false}
        allDay={
          <AllDayRow label={t("allDay")} targets={kitDays.map((day) => day.id)}>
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
                hours: otherHourLabels(anchor, clock.zone, settings.secondZone, clock.zones),
              }
            : undefined
        }
        hourHeight={hours.hourPx}
        now={
          model.now === null ? undefined : { minutes: model.now.minutes, label: clockOf(model.now.minutes) }
        }
        onDayPointerDown={props.onSlot}
        onDayContextMenu={context.time}
        onDayMenuKey={context.timeKey}
        scrollRoomForSheet={props.revealOpen && plan.device === "phone"}
        scrollRef={hours.ref}
        scrollGestures={swipe}
        onScroll={hours.onScroll}
      />
    </section>
  );
}

function dayPills(
  pills: ReturnType<typeof useTimeGrid<CalendarEventView>>["lane"]["pills"],
  props: CalendarViewProps,
  t: ReturnType<typeof useText>,
  calendar: ReturnType<typeof useText>,
  eventProps: ReturnType<typeof useCalendarMenu>["eventProps"],
  locale: string,
) {
  const { openId } = props;
  return pills.map((p) => (
    <EventChip
      key={p.item.id}
      size="pill"
      {...pillChip(p, p.item.id === openId)}
      description={pillDescription(p.item, props, calendar, locale)}
      dayEdges={
        props.onDrag && (openId === null || openId === p.item.id) && !p.item.viewOnly
          ? {
              start: p.before ? undefined : calendar("actions.resizeStart"),
              end: p.after ? undefined : calendar("actions.resizeEnd"),
            }
          : undefined
      }
      label={allDayLabel(p.item, t, calendar)}
      style={{ gridColumn: "2 / 3", gridRow: p.row + 1 }}
      onPress={() => props.onOpen(p.item.ref)}
      {...eventProps<HTMLButtonElement>(p.item)}
      onPointerDown={props.onDrag ? (event) => props.onDrag?.(p.item.id, event) : undefined}
    />
  ));
}

export const dayView: CalendarView = { View: DayView, span: (anchor) => daySpan(anchor) };

/** What a pill says of its own days: one day, or its first and last joined as the form joins a span, then its room. */
export function pillDescription(
  item: CalendarEventView,
  props: CalendarViewProps,
  calendar: ReturnType<typeof useText>,
  locale: string,
): string | undefined {
  const span = daySpanOf(item, props.clock.zone, props.clock.zones);
  if (span === null || !span.allDay) return undefined;
  const first = dayHead(dayOfIso(span.first)!, locale).label;
  const dates =
    span.first === span.last
      ? first
      : `${first} ${calendar("create.toWord")} ${dayHead(dayOfIso(span.last)!, locale).label}`;
  return withRoom(dates, item);
}

/** The words of a meeting with its room after a middle dot, when a non-letter meeting has a room of its own. */
export function withRoom(words: string, item: CalendarEventView): string {
  const room = item.letter ? undefined : item.second?.trim();
  if (!room || room === item.title.trim()) return words;
  return `${words} · ${room}`;
}

export function freeHours(t: ReturnType<typeof useText>, minutes: number): string {
  const total = Math.round(minutes);
  const h = Math.floor(total / 60);
  const m = total % 60;
  return m === 0 ? t("freeHours", { hours: h }) : t("freeHoursMinutes", { hours: h, minutes: m });
}

function outOfSight(
  day: TimeGridDay<CalendarEventView>,
  side: "above" | "below",
  t: ReturnType<typeof useText>,
  calendar: ReturnType<typeof useText>,
  say: (segment: Segment<CalendarEventView>) => string,
  show: ReturnType<typeof useHoursScroller>["show"],
) {
  const list = side === "above" ? day.above : day.below;
  const nearest = list.length > 0 ? day.blocks.find((b) => b.item.id === list[0]!.item.id) : undefined;
  return nearest === undefined ? null : (
    <OutOfSightCapsule
      side={side}
      items={list.map((s) => {
        const text = say(s);
        const spoken = withRoom(withState(text, s.item, calendar), s.item);
        return s.item.tone === null
          ? { kind: "outlined" as const, text, spoken }
          : { kind: "calendar" as const, tone: s.item.tone, text, spoken };
      })}
      label={t(side, { count: list.length })}
      onPress={() => show(nearest.top, side)}
    />
  );
}

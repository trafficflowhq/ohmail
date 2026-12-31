import { useLayoutEffect, useRef } from "react";
import type {
  CSSProperties,
  HTMLAttributes,
  MouseEventHandler,
  PointerEvent,
  ReactNode,
  Ref,
  UIEventHandler,
} from "react";
import { Icon, type IconName } from "../../icons/Icon.js";
import { cx } from "../tone.js";
import { useDescriptionWords } from "../../base/DescriptionWords.js";
import { useHoursRoom } from "./hours-room.js";
import { NowLine } from "./NowLine.js";
import { dayColumn, hourGivesWay, minuteTop } from "./time-grid-layout.js";
import "./grid-sheet.css";
import "./time-grid.css";

/** Dated mail at its hour: a round mark at the column's end. */
export interface TimeGridMark {
  id: string;
  /** Its time, in minutes of the day. */
  minutes: number;
  icon: IconName;
  /** What it is and which letter, said in full. */
  label: string;
  onPress?: MouseEventHandler<HTMLButtonElement>;
}

export interface TimeGridDay {
  /** The app's own name for the day. */
  id: string;
  /** The head: the weekday in short, the date's number, and the day named in full. */
  weekday: string;
  /** Complete the visible weekday and date for a week heading. */
  monthAndYear?: string;
  date: string;
  label: string;
  today?: boolean;
  weekend?: boolean;
  /** The day you picked, where it is not today. */
  picked?: boolean;
  /** What stands in the day's hours: its chips, each placed by its own `place`. */
  children?: ReactNode;
  marks?: TimeGridMark[];
  /** The free stretch between two events, printed at its middle minute. */
  free?: { minutes: number; text: string }[];
  /** The hour the keys stand on. */
  cursor?: { minutes: number; length: number };
  /** What lies out of sight above and below: an out-of-sight capsule each. */
  above?: ReactNode;
  below?: ReactNode;
}

export interface TimeGridProps {
  days: TimeGridDay[];
  /** `false` leaves the day heads out: the day alone, whose head is the view's own title. */
  heads?: boolean;
  /** The lane above the hours: an all-day row. */
  allDay?: ReactNode;
  /** The first hour drawn, and one label for each hour line from it on: the last line is the last label. */
  firstHour: number;
  hourLabels: string[];
  secondAxis?: { readonly label: string; readonly hours: readonly string[] };
  /** An hour's height in px. The app reads it from the room it has. */
  hourHeight: number;
  /** Now, in minutes of the day, and its time as it is written. Drawn on today, inside the hours. */
  now?: { minutes: number; label: string };
  dragPreview?: (day: string, hourHeight: number) => ReactNode;
  /** A narrow window: titles and marks at the small size. */
  dense?: boolean;
  /** The unfolded phone: the index of the first day after the hinge. */
  crease?: number;
  onDayPress?: (id: string) => void;
  /** A press on a day's empty time: the start of a draft. */
  onDayPointerDown?: (id: string, event: PointerEvent<HTMLDivElement>) => void;
  onDayMenuKey?: (day: string, minute: number, event: import("react").KeyboardEvent<HTMLDivElement>) => void;
  onDayContextMenu?: (id: string, event: React.MouseEvent<HTMLDivElement>) => void;
  /** The hours' scroller: the app opens it on the hours it set. */
  scrollRef?: Ref<HTMLDivElement>;
  /** Leave room to scroll every hour above an open sheet. */
  scrollRoomForSheet?: boolean;
  scrollGestures?: Pick<
    HTMLAttributes<HTMLDivElement>,
    "onPointerDown" | "onPointerCancel" | "onPointerUp" | "onClickCapture"
  > & { "data-calendar-swipe"?: string };
  onScroll?: UIEventHandler<HTMLDivElement>;
}

interface Frame {
  firstHour: number;
  hourHeight: number;
  crease: number;
  /** Now, where a line of now is drawn at all. */
  nowAt: number | null;
}

function Heads({
  days,
  crease,
  onDayPress,
}: {
  days: TimeGridDay[];
  crease: number;
  onDayPress?: (id: string) => void;
}) {
  return (
    <div className="oh-tg-heads">
      <span />
      {days.map((d, i) => (
        <button
          key={d.id}
          type="button"
          className="oh-control oh-tg-day"
          style={{ gridColumn: dayColumn(i, crease) }}
          data-today={d.today ? "" : undefined}
          data-weekend={d.weekend ? "" : undefined}
          data-picked={d.picked && !d.today ? "" : undefined}
          aria-label={d.monthAndYear ? `${d.weekday} ${d.date} ${d.monthAndYear}` : d.label}
          aria-current={d.today ? "date" : undefined}
          onClick={onDayPress ? () => onDayPress(d.id) : undefined}
        >
          <span className="oh-tg-wd">{d.weekday}</span>{" "}
          <span className="oh-tg-dn" data-today-pulse-target={d.today ? "badge" : undefined}>
            {d.date}
          </span>
        </button>
      ))}
    </div>
  );
}

function Edge({ side, days, crease }: { side: "above" | "below"; days: TimeGridDay[]; crease: number }) {
  return (
    <div className="oh-tg-edge" data-side={side}>
      {days.map((d, i) => {
        const capsule = side === "above" ? d.above : d.below;
        return capsule ? (
          <span key={d.id} className="oh-tg-edge-cell" style={{ gridColumn: dayColumn(i, crease) }}>
            {capsule}
          </span>
        ) : null;
      })}
    </div>
  );
}

function Column({
  day,
  index,
  frame,
  props,
}: {
  day: TimeGridDay;
  index: number;
  frame: Frame;
  props: TimeGridProps;
}) {
  const column = useRef<HTMLDivElement>(null);
  const hasCursor = !!day.cursor && !!props.onDayMenuKey;
  useLayoutEffect(() => {
    const canvas = column.current;
    const owner = canvas?.ownerDocument;
    if (!hasCursor || !canvas || !owner) return;
    const active = owner.activeElement;
    if (active === owner.body) {
      canvas.focus({ preventScroll: true });
      return;
    }
    // The old day keeps the keyboard at tabindex -1 when the cursor moves across;
    // hand it over only when both days share one grid.
    if (active instanceof HTMLElement && active.matches('.oh-tg-in[tabindex="-1"]')) {
      const grid = canvas.closest(".oh-tg-grid");
      if (grid !== null && active.closest(".oh-tg-grid") === grid) {
        canvas.focus({ preventScroll: true });
      }
    }
  }, [hasCursor]);
  const at = (minutes: number): number => minuteTop(minutes, frame.firstHour, frame.hourHeight);
  const { onDayPointerDown, onDayContextMenu, onDayMenuKey } = props;
  const { attrs, words } = useDescriptionWords(
    day.cursor
      ? `${String(Math.floor(day.cursor.minutes / 60)).padStart(2, "0")}:${String(day.cursor.minutes % 60).padStart(2, "0")}`
      : undefined,
  );
  return (
    <div
      className="oh-tg-col"
      style={{ gridColumn: dayColumn(index, frame.crease) }}
      data-today={day.today ? "" : undefined}
      data-weekend={day.weekend ? "" : undefined}
      data-divider={index > 0 && index !== frame.crease ? "" : undefined}
    >
      <div
        ref={column}
        className="oh-tg-in"
        data-cal-drop-day={day.id}
        data-cal-drop-kind="time"
        role="group"
        aria-label={day.label}
        aria-current={day.picked || undefined}
        {...attrs}
        tabIndex={onDayContextMenu ? (day.cursor ? 0 : -1) : undefined}
        onKeyDown={
          day.cursor && onDayMenuKey ? (e) => onDayMenuKey(day.id, day.cursor!.minutes, e) : undefined
        }
        onPointerDown={onDayPointerDown ? (e) => onDayPointerDown(day.id, e) : undefined}
        onContextMenu={onDayContextMenu ? (e) => onDayContextMenu(day.id, e) : undefined}
      >
        {props.dragPreview?.(day.id, frame.hourHeight)}
        {day.children}
        {day.marks?.map((m) => (
          <button
            key={m.id}
            type="button"
            className="oh-control oh-tg-mark"
            style={{ top: at(m.minutes) }}
            aria-label={m.label}
            data-tip={m.label}
            onClick={m.onPress}
          >
            <Icon name={m.icon} size={16} className="oh-tg-mark-ico" />
          </button>
        ))}
        {day.free?.map((f) => (
          <span key={f.minutes} className="oh-tg-free" style={{ top: at(f.minutes) }}>
            {f.text}
          </span>
        ))}
        {day.today && frame.nowAt !== null ? <NowLine top={at(frame.nowAt)} /> : null}
        {day.cursor ? (
          <i
            className="oh-tg-cursor"
            aria-hidden
            style={{ top: at(day.cursor.minutes), height: (day.cursor.length * frame.hourHeight) / 60 - 2 }}
          />
        ) : null}
        {words}
      </div>
    </div>
  );
}

/**
 * The week and the day: the day heads, the all-day lane, and the hours with a column for each day.
 * The heads and the lane stay put while the hours scroll. Where each event stands is the app's to
 * say (a chip's `place`); the grid draws the hours, today's line of now, mail's marks and the free
 * stretches from the minutes it is handed.
 */
export function TimeGrid(props: TimeGridProps) {
  const {
    days,
    heads = true,
    allDay,
    firstHour,
    hourLabels,
    secondAxis,
    hourHeight,
    now,
    dense,
    scrollRef,
    scrollGestures,
    onScroll,
  } = props;
  const crease =
    props.crease !== undefined && props.crease > 0 && props.crease < days.length ? props.crease : 0;
  const lastHour = firstHour + hourLabels.length - 1;
  const inHours = now !== undefined && now.minutes >= firstHour * 60 && now.minutes <= lastHour * 60;
  const nowAt = now !== undefined && inHours && days.some((d) => d.today) ? now.minutes : null;
  const frame: Frame = { firstHour, hourHeight, crease, nowAt };
  // The hour labels, with the current time spliced in between its neighbours rather than after them.
  const axisHours: ReactNode[] = hourLabels.map((label, i) =>
    hourGivesWay(firstHour + i, nowAt, hourHeight) ? null : (
      <span key={i} className="oh-tg-hr" style={{ top: i * hourHeight }}>
        {label}
      </span>
    ),
  );
  if (now !== undefined && nowAt !== null) {
    axisHours.splice(
      Math.ceil(nowAt / 60) - firstHour,
      0,
      <span
        key="now"
        className="oh-tg-hr"
        data-now=""
        aria-current="time"
        style={{ top: minuteTop(nowAt, firstHour, hourHeight) }}
      >
        {now.label}
      </span>,
    );
  }
  const style = {
    "--oh-tg-days": days.length,
    "--oh-tg-hour": `${hourHeight}px`,
    "--oh-tg-hours": hourLabels.length - 1,
    ...(crease ? { "--oh-tg-a": crease, "--oh-tg-b": days.length - crease } : null),
  } as CSSProperties;
  const axis = useRef<HTMLDivElement>(null);
  useHoursRoom(axis, secondAxis !== undefined, nowAt !== null);
  return (
    <div
      className={cx("oh-cal-sheet", "oh-tg")}
      data-second-zone={secondAxis ? "" : undefined}
      data-dense={dense ? "" : undefined}
      data-single-day={days.length === 1 ? "" : undefined}
      data-crease={crease || undefined}
      style={style}
    >
      {heads ? <Heads days={days} crease={crease} onDayPress={props.onDayPress} /> : null}
      {allDay}
      <div
        className="oh-tg-scroll"
        data-today-scroll=""
        data-scroll-room={props.scrollRoomForSheet ? "" : undefined}
        ref={scrollRef}
        onScroll={onScroll}
        {...scrollGestures}
      >
        <Edge side="above" days={days} crease={crease} />
        <div className="oh-tg-grid">
          <div className="oh-tg-axis" ref={axis}>
            {axisHours}
            {secondAxis ? (
              <div role="group" aria-label={secondAxis.label}>
                {secondAxis.hours.map((label, i) => (
                  <span key={i} className="oh-tg-hr" data-second="" style={{ top: i * hourHeight }}>
                    {label}
                  </span>
                ))}
              </div>
            ) : null}
          </div>
          {days.map((d, i) => (
            <Column key={d.id} day={d} index={i} frame={frame} props={props} />
          ))}
        </div>
        <Edge side="below" days={days} crease={crease} />
      </div>
    </div>
  );
}

import { useId, type MouseEventHandler } from "react";
import { Button } from "../../base/Primitives/Button.js";
import { EndDot } from "../../base/Primitives/EndDot.js";
import { DescriptionWords } from "../../base/DescriptionWords.js";
import { useReplacementFocus } from "../../base/use-replacement-focus.js";
import { cx, toneOf, toneStyle, type CalendarTone } from "../tone.js";
import { CalendarSquare } from "../Grids/CalendarSquare.js";
import { WeekNumber, type WeekNumberProps } from "../Grids/WeekNumber.js";
import { useDayKeys } from "./day-keys.js";
import "./mini-month.css";

export interface MiniMonthDay {
  /** The app's own name for the day. */
  id: string;
  number: string;
  /** The day named in full: "Tuesday 10 November". */
  label: string;
  today?: boolean;
  weekend?: boolean;
  /** The day you picked. Today keeps its own colour and is said to be picked too. */
  picked?: boolean;
  /** A day of the month before or after. */
  outside?: boolean;
  /** A day that cannot be picked here: in the second ink of a day outside the month, answering no pointer, and said to be unavailable. */
  disabled?: boolean;
  /** A day with something: its date is bold. */
  busy?: boolean;
  /** A spoken note about the day beyond its name, read after it. */
  description?: string;
  marks?: readonly CalendarTone[];
  run?: { readonly tone: CalendarTone; readonly first: boolean; readonly last: boolean };
  /** The week on screen stands on one band: where this day lies in it. */
  band?: "in" | "start" | "end" | "only";
}

export interface MiniMonthHead {
  /** The month's name, with its year where that is another one. */
  title: string;
  /** The month holds today: its dot is hot. */
  hot: boolean;
  /** Without a press: there is nothing to find that way, and the way on is off. */
  before: { label: string; onPress?: MouseEventHandler<HTMLButtonElement> };
  after: { label: string; onPress?: MouseEventHandler<HTMLButtonElement> };
  /** A press on the month's name goes to that month: its name where the title is not its whole name. */
  open?: { label?: string; onPress?: MouseEventHandler<HTMLButtonElement> };
}

export interface MiniMonthProps {
  /** The head: the month's name and the two ways on. Left out in a menu, and in a widget. */
  head?: MiniMonthHead;
  /** The seven weekdays, one letter each, in the week's order. */
  weekdays: string[];
  /** Six weeks of days. */
  days: MiniMonthDay[];
  /** `picker`: where a day is chosen, the days of its own month alone. */
  size?: "rail" | "phone" | "widget" | "strip" | "year" | "picker";
  label?: string;
  /** The marked days of the phone month view use tighter rows than the Agenda picker. */
  compactDays?: boolean;
  /** Mark busy days with a dot beneath the date. */
  busyDots?: boolean;
  /** One for each row, where the setting is on; `null` leaves a row without. */
  weekNumbers?: (Pick<WeekNumberProps, "number" | "label" | "description"> | null)[];
  onDayPointerDown?: (id: string, event: React.PointerEvent<HTMLButtonElement>) => void;
  onDayPress?: (id: string) => void;
  /** The keys came to rest on a day: for a month whose chosen day is the one that holds them. */
  onDayRest?: (id: string) => void;
  /** A press on a week's number, by its row from 0. */
  onWeekPress?: (row: number) => void;
  /** The keys go to the day that holds them as it is drawn: a picker in a menu. Not where a finger is used. */
  takesKeys?: boolean;
}

/**
 * A month to find a day in. A day with something is marked by a bold date alone; today and the
 * picked day carry their disc. A selected week or a multi-day event may carry a band.
 * Its days are one stop of Tab, walked by the keys (`day-keys.ts`).
 */
export function MiniMonth({
  head,
  weekdays,
  days,
  size = "rail",
  label,
  weekNumbers,
  onDayPress,
  onDayRest,
  onDayPointerDown,
  onWeekPress,
  takesKeys,
  compactDays,
  busyDots,
}: MiniMonthProps) {
  const { grid, before, after, stopId, hold, keys } = useDayKeys(days, size, takesKeys, onDayPress);
  /* A month arrow the browser turns off must hand the keys to the day that holds them, not lose them. */
  const arrow = useReplacementFocus(grid, 'button[tabindex="0"]:not(:disabled)', undefined, true);
  const rest = (id: string) => {
    hold(id);
    onDayRest?.(id);
  };
  const prefix = useId();
  const columns = size === "strip" && weekdays.length === 5 ? 5 : 7;
  const weeks = Array.from({ length: Math.ceil(days.length / columns) }, (_, r) =>
    days.slice(r * columns, (r + 1) * columns),
  );
  /* The compact phone month has no head; the grid takes the month's name from the dates it covers. */
  const range = size === "phone" && compactDays ? rangeLabel(days) : undefined;

  return (
    <div
      className="oh-mini"
      data-size={size === "rail" ? undefined : size}
      data-week-numbers={weekNumbers?.some(Boolean) ? "" : undefined}
      data-compact-days={compactDays ? "" : undefined}
      data-busy-dots={busyDots ? "" : undefined}
      data-weekdays={columns === 5 ? "" : undefined}
    >
      {head ? miniMonthHead(head, before, after, arrow) : null}
      <div className="oh-mini-grid">
        {/* The grid, its weeks and its cells are said, and laid out by the grid around them. */}
        <div
          ref={grid}
          className="oh-mini-days"
          role="grid"
          aria-label={label ?? head?.title ?? range}
          onKeyDown={keys}
        >
          {weekdays.map((letter, i) => (
            <span key={i} className="oh-mini-wd" aria-hidden>
              {letter}
            </span>
          ))}
          {weeks.map((week, r) => (
            <div key={r} className="oh-mini-days" role="row">
              {week.map((d, c) => (
                <span
                  key={d.id}
                  className="oh-mini-days"
                  role="gridcell"
                  aria-selected={d.picked ? true : undefined}
                >
                  {miniDay(
                    d,
                    stopId,
                    rest,
                    onDayPress,
                    onDayPointerDown,
                    d.description ? `${prefix}-day-${r}-${c}` : undefined,
                  )}
                </span>
              ))}
            </div>
          ))}
        </div>
        {weekNumbers?.map((w, row) =>
          w ? (
            <WeekNumber
              key={row}
              number={w.number}
              label={w.label}
              description={w.description}
              style={{ gridRow: `${row + 2} / ${row + 3}` }}
              onPress={onWeekPress ? () => onWeekPress(row) : undefined}
            />
          ) : null,
        )}
      </div>
    </div>
  );
}

/** The name of the days the grid covers: first and last in order, one alone, none at all left out. */
function rangeLabel(days: MiniMonthDay[]): string | undefined {
  const inside = days.filter((d) => !d.outside);
  const first = inside[0]?.label;
  const last = inside[inside.length - 1]?.label;
  if (!first || !last) return undefined;
  return first === last ? first : `${first} – ${last}`;
}

/** One day's button, with its run, its disc and its marks. */
function miniDay(
  d: MiniMonthDay,
  stopId: string | undefined,
  rest: (id: string) => void,
  onDayPress: MiniMonthProps["onDayPress"],
  onDayPointerDown: MiniMonthProps["onDayPointerDown"],
  descriptionId?: string,
) {
  return (
    <button
      type="button"
      className="oh-control oh-mini-day"
      data-out={d.outside ? "" : undefined}
      data-off={d.disabled ? "" : undefined}
      disabled={d.disabled}
      data-today={d.today ? "" : undefined}
      data-weekend={d.weekend ? "" : undefined}
      data-picked={d.picked && !d.today ? "" : undefined}
      data-busy={d.busy ? "" : undefined}
      data-band={
        d.band ??
        (d.run ? (d.run.first ? (d.run.last ? "only" : "start") : d.run.last ? "end" : "in") : undefined)
      }
      aria-label={d.label}
      aria-description={d.description}
      aria-describedby={d.description ? descriptionId : undefined}
      aria-current={d.today ? "date" : undefined}
      tabIndex={d.id === stopId ? 0 : -1}
      onFocus={() => rest(d.id)}
      data-cal-drop-day={onDayPointerDown ? d.id : undefined}
      data-cal-drop-kind={onDayPointerDown ? "month" : undefined}
      onPointerDown={onDayPointerDown ? (e) => onDayPointerDown(d.id, e) : undefined}
      onClick={onDayPress ? () => onDayPress(d.id) : undefined}
    >
      {d.description && descriptionId ? <DescriptionWords id={descriptionId} text={d.description} /> : null}
      {d.run ? (
        <span
          aria-hidden
          className={cx("oh-mini-run", toneOf(d.run.tone).className)}
          data-tone={toneOf(d.run.tone)["data-tone"]}
          data-first={d.run.first || undefined}
          data-last={d.run.last || undefined}
          style={toneStyle(d.run.tone)}
        />
      ) : null}
      <span className="oh-mini-disc" data-today-pulse-target={d.today ? "badge" : undefined}>
        {d.number}
      </span>
      {d.marks?.length ? (
        <span className="oh-mini-marks" aria-hidden>
          {d.marks.map((tone, index) => (
            <CalendarSquare key={index} size={6} tone={tone} eventMark="grid" />
          ))}
        </span>
      ) : null}
    </button>
  );
}

function miniMonthHead(
  head: MiniMonthHead,
  before: ReturnType<typeof useDayKeys>["before"],
  after: ReturnType<typeof useDayKeys>["after"],
  keep: ReturnType<typeof useReplacementFocus>,
) {
  return (
    <div className="oh-mini-head" {...keep}>
      {head.open ? (
        <button
          type="button"
          className="oh-control oh-display oh-mini-title"
          data-press=""
          aria-label={head.open.label}
          onClick={head.open.onPress}
        >
          <EndDot kind={head.hot ? "hot" : "ink"}>{head.title}</EndDot>
        </button>
      ) : (
        <span className="oh-display oh-mini-title">
          <EndDot kind={head.hot ? "hot" : "ink"}>{head.title}</EndDot>
        </span>
      )}
      <Button
        ref={before}
        kind="quiet"
        size="s"
        icon="back"
        label={head.before.label}
        disabled={!head.before.onPress}
        onPress={head.before.onPress}
      />
      <Button
        ref={after}
        kind="quiet"
        size="s"
        icon="fwd"
        label={head.after.label}
        disabled={!head.after.onPress}
        onPress={head.after.onPress}
      />
    </div>
  );
}

/**
 * THE YEAR: twelve months of six weeks. A day with something is busy (in its own month only); a run of
 * two days or more is a line under its days, broken at each week's edge.
 */
import { weekOf, type ZoneSource } from "@ohmail/cal-core";
import {
  addDays,
  dayIdOf,
  dayNumberOf,
  daySpanOf,
  firstOfMonth,
  monthOfDay,
  weekStartOf,
  type DayId,
  type MonthId,
  type Placed,
} from "./days.js";

export interface YearQuery<T extends Placed> {
  readonly year: number;
  readonly weekStart: number;
  readonly today: DayId;
  readonly picked: DayId | null;
  readonly zone: string;
  /** The zone rules the view places by: the same for every view. */
  readonly zones: ZoneSource;
  readonly items: readonly T[];
  readonly keyOf: (item: T) => string;
}

export interface YearRun {
  readonly key: string;
  /** The run's first day, or the first of its week here. */
  readonly first: boolean;
  /** The run's last day, or the last of its week here. */
  readonly last: boolean;
}

export interface YearDay {
  readonly id: DayId;
  readonly day: number;
  readonly outside: boolean;
  readonly today: boolean;
  readonly picked: boolean;
  /** How many items cover the day; zero when it lies outside its month. */
  readonly count: number;
  readonly busy: boolean;
  readonly run: YearRun | null;
}

export interface YearMonth {
  readonly month: MonthId;
  /** It holds today. */
  readonly hot: boolean;
  /** Six weeks, 42 days. */
  readonly days: readonly YearDay[];
  /** Each of its six rows: its first day and the week's number. */
  readonly rows: readonly { readonly first: DayId; readonly week: number }[];
}

export interface YearData {
  readonly year: number;
  readonly months: readonly YearMonth[];
  readonly unplaced: number;
}

export function yearMonths<T extends Placed>(q: YearQuery<T>): YearData {
  const count = new Map<number, number>();
  /* The first run that covers a day, the longest first: one line under a day. */
  const runOn = new Map<number, { key: string; first: number; last: number }>();
  const runs: { key: string; first: number; last: number }[] = [];
  let unplaced = 0;
  for (const item of q.items) {
    const span = daySpanOf(item, q.zone, q.zones);
    if (span === null) {
      unplaced++;
      continue;
    }
    const first = dayNumberOf(span.first)!;
    const last = dayNumberOf(span.last)!;
    for (let d = first; d <= last; d++) count.set(d, (count.get(d) ?? 0) + 1);
    if (last > first) runs.push({ key: q.keyOf(item), first, last });
  }
  runs.sort((a, b) => b.last - b.first - (a.last - a.first) || a.first - b.first);
  for (const r of runs) for (let d = r.first; d <= r.last; d++) if (!runOn.has(d)) runOn.set(d, r);
  const months: YearMonth[] = [];
  for (let m = 1; m <= 12; m++) {
    const month = `${String(q.year).padStart(4, "0")}-${String(m).padStart(2, "0")}`;
    const start = weekStartOf(firstOfMonth(month), q.weekStart);
    const s = dayNumberOf(start)!;
    const days: YearDay[] = [];
    for (let i = 0; i < 42; i++) {
      const n = s + i;
      const id = dayIdOf(n);
      const outside = monthOfDay(id) !== month;
      const r = outside ? undefined : runOn.get(n);
      days.push({
        id,
        day: Number(id.slice(8, 10)),
        outside,
        today: id === q.today,
        picked: id === q.picked && id !== q.today,
        count: outside ? 0 : (count.get(n) ?? 0),
        busy: !outside && (count.get(n) ?? 0) > 0,
        run: r
          ? { key: r.key, first: n === r.first || i % 7 === 0, last: n === r.last || i % 7 === 6 }
          : null,
      });
    }
    months.push({
      month,
      hot: monthOfDay(q.today) === month,
      days,
      rows: Array.from({ length: 6 }, (_, w) => ({
        first: addDays(start, w * 7),
        week: weekOf(s + w * 7, q.weekStart).week,
      })),
    });
  }
  return { year: q.year, months, unplaced };
}

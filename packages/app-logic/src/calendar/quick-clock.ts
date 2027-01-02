export type Part<T> = { size: number; value: T; keep?: boolean };
export type ClockPart = { from: number; to?: number };
export const DAY = 1440;
export const found = <T>(size: number, value: T, keep = false): Part<T> => ({ size, value, keep });

/** One typed time. `explicit`: it reads as a time alone. `nought`: written from a leading zero, so by 24 hours. */
type Clock = { hour: number; minute: number; suffix: string; explicit: boolean; nought: boolean };
export function clock(word: string, suffix = ""): Clock | undefined {
  const match = /^(\d{1,2})(?:[:.](\d{2}))?(am|pm)?$/.exec(word);
  if (!match) return undefined;
  const hour = Number(match[1]);
  const minute = Number(match[2] ?? 0);
  const sign = match[3] ?? suffix;
  const max = sign === "am" || sign === "pm" ? 12 : 23;
  if (hour > max || (max === 12 && hour === 0) || minute > 59) return undefined;
  return { hour, minute, suffix: sign, explicit: !!(match[2] || sign), nought: word.startsWith("0") };
}
export function clockMinute({ hour, minute, suffix }: Clock): number {
  return (suffix === "am" || suffix === "pm" ? (hour % 12) + (suffix === "pm" ? 12 : 0) : hour) * 60 + minute;
}

/** Two read ends as one stretch of time. The end may lie in the next day. */
export function rangePart(
  headed: boolean,
  size: number,
  start?: Clock,
  end?: Clock,
): Part<ClockPart> | undefined {
  if (!start || !end || (!headed && !start.explicit && !end.explicit)) return undefined;
  // A start written with minutes is not marked am/pm, yet a growing afternoon range still means pm.
  // A zero-padded start is already 24-hour time, so a PM ending cannot rewrite it.
  const inheritsEnd =
    start.suffix === "" &&
    end.suffix === "pm" &&
    start.hour < 12 &&
    end.hour < 12 &&
    start.hour * 60 + start.minute < end.hour * 60 + end.minute;
  if (
    (!start.nought || end.suffix !== "pm") &&
    (!start.explicit || inheritsEnd) &&
    /^(am|pm)$/.test(end.suffix) &&
    start.hour >= 1 &&
    start.hour <= 12
  ) {
    // An end at noon counts up from morning, so start takes the opposite half.
    start.suffix =
      end.hour === 12 && start.hour <= 11
        ? end.suffix === "pm"
          ? "am"
          : "pm"
        : start.hour > end.hour && start.hour !== 12 && end.suffix === "pm"
          ? "am"
          : end.suffix;
  }
  const from = clockMinute(start);
  const to = clockMinute(end);
  if (from === to) return undefined;
  // A bare end hour is the same day's afternoon when it still fits behind the start; "0:00" and "06:15" are not bare.
  const bare =
    !end.nought && !/^(am|pm)$/.test(end.suffix) && end.hour <= 12 && start.hour <= 12 && to + 720 > from;
  return found(size, { from, to: bare && to < from ? to + 720 : to < from ? to + DAY : to });
}

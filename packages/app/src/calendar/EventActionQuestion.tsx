import { parseRRule, platformZoneName, type CalendarEventRecord } from "@ohmail/app-logic/calendar";
import { dateLocale, dateStamp } from "@ohmail/app-logic/text/format";
import { QuestionBeforeAct } from "@ohmail/ui/calendar";
import { useLocale, useText, type Text } from "../text/index.js";
import { guestNames } from "./event-words.js";
import type { EventActions } from "./use-event-actions.js";

type Rule = NonNullable<ReturnType<typeof parseRRule>>;
type CivilDate = { year: number; month: number; day: number };

const DAYS = ["MO", "TU", "WE", "TH", "FR", "SA", "SU"];
const WEEKDAYS = DAYS.slice(0, 5);

function dateOf({ year, month, day }: CivilDate): Date {
  const date = new Date(0);
  date.setUTCFullYear(year, month - 1, day);
  return date;
}

function ordinalName(ordinal: number, t: Text): string {
  const order =
    ["first", "second", "third", "fourth"][ordinal - 1] ??
    (ordinal === -1 ? "last" : ordinal < 0 ? "fromEnd" : "numbered");
  return t("actions.repeat.ordinal", { order, count: Math.abs(ordinal) });
}

/** Whether the rule fits the short monthly or yearly sentence: one day each time, or one day in several named months. */
function fitsPatternLine(rule: Rule): boolean {
  const { byDay, byMonth, byMonthDay, bySetPos, byWeekNo, byYearDay } = rule;
  if (byWeekNo.length || byYearDay.length) return false;
  // A yearly day with no month falls in every month, so it does not name one day.
  if (rule.freq === "MONTHLY") {
    if (byMonth.length) return false;
  } else if (rule.freq !== "YEARLY") {
    return false;
  } else if (byMonth.length > 1) {
    // Several named months read out with one fixed day in each, or with one numbered weekday in each.
    // A set position selects across the whole year, so it never names one day in every month.
    if (bySetPos.length) return false;
    if (!byDay.length && (byMonthDay.length !== 1 || byMonthDay[0]! < 1)) return false;
  } else if (byDay.length || byMonthDay.length ? byMonth.length !== 1 : byMonth.length > 1) {
    return false;
  }
  if (!byDay.length) return !bySetPos.length && byMonthDay.length <= 1 && !byMonthDay.some((d) => d < 0);
  // A weekday is one day only with its place in the month.
  const placed = byDay[0]!.ordinal ? !bySetPos.length : bySetPos.length === 1;
  return byDay.length === 1 && placed && !byMonthDay.length;
}

/** A clock the rule names holds for the whole series, so the short line is true of it only at the start clock. */
function keepsStartClock(rule: Rule, stamp: string): boolean {
  const lists = [rule.byHour, rule.byMinute, rule.bySecond];
  const clock = /T(\d{2})(\d{2})(\d{2})/.exec(stamp);
  if (!clock) return lists.every((list) => !list.length);
  const parts = [Number(clock[1]), Number(clock[2]), Number(clock[3])];
  return lists.every((list, index) => !list.length || (list.length === 1 && list[0] === parts[index]));
}

function patternLine(rule: Rule, start: CivilDate, t: Text, locale: string, stamp: string): string | null {
  // Several clock times, or one the start clock does not show, happen at hours the short line never says.
  if (!keepsStartClock(rule, stamp)) return null;
  // Limits such as a month or a place in the month are not said by the short daily and weekly lines.
  if (
    (rule.freq === "DAILY" || rule.freq === "WEEKLY") &&
    (rule.byMonth.length ||
      rule.byMonthDay.length ||
      rule.byYearDay.length ||
      rule.byWeekNo.length ||
      rule.bySetPos.length)
  )
    return null;
  const weekday = new Intl.DateTimeFormat(locale, { weekday: "long", timeZone: "UTC" });
  const names = rule.byDay.map((part) => weekday.format(Date.UTC(1970, 0, 5 + DAYS.indexOf(part.weekday))));
  if (
    (rule.freq === "DAILY" || rule.freq === "WEEKLY") &&
    rule.interval === 1 &&
    rule.byDay.length === WEEKDAYS.length &&
    WEEKDAYS.every((name) => rule.byDay.some((part) => part.weekday === name && part.ordinal === 0))
  ) {
    return t("actions.repeat.weekdays");
  }
  // A daily rule with chosen days says more than "Every day"; the full rule is honest about both.
  if (rule.freq === "DAILY" && rule.byDay.length) return null;
  if (rule.freq === "DAILY" && rule.interval === 1 && rule.count === null && rule.until === null)
    return t("repeat.everyDay");
  if (rule.freq === "DAILY") return t("actions.repeat.daily", { count: rule.interval });
  if (rule.freq === "WEEKLY") {
    const days = names.length ? names : [weekday.format(dateOf(start))];
    return t("actions.repeat.on", {
      frequency: t("actions.repeat.weekly", { count: rule.interval }),
      days: new Intl.ListFormat(locale).format(days),
    });
  }
  if (!fitsPatternLine(rule)) return null;
  const day = rule.byMonthDay[0] ?? start.day;
  // "The first Tuesday" is said either way a rule can write it: 1TU, or TU with its position apart (BYSETPOS=1).
  const ordinal =
    rule.byDay[0]?.ordinal ||
    (rule.byDay.length === 1 && rule.bySetPos.length === 1 ? rule.bySetPos[0] : undefined);
  if (rule.freq === "MONTHLY") {
    const count = rule.interval;
    return ordinal && names[0]
      ? t("actions.repeat.monthlyWeekday", { count, ordinal: ordinalName(ordinal, t), weekday: names[0] })
      : t("actions.repeat.monthlyDate", { count, day });
  }
  if (rule.freq === "YEARLY") {
    const weekday = ordinal && names[0];
    // The weekday sentence needs only the month; a start day such as 31 would roll a short month over.
    const dayForMonth = weekday ? 1 : day;
    const months = [...new Set(rule.byMonth.length ? rule.byMonth : [start.month])].sort((a, b) => a - b);
    if (rule.byMonth.length > 1) {
      // A month too short for the day would roll a date into another month, so the whole rule falls back.
      for (const month of months) {
        if (dateOf({ year: 2000, month, day: dayForMonth }).getUTCMonth() !== month - 1) return null;
      }
    }
    const format = new Intl.DateTimeFormat(dateLocale(locale), {
      month: "long",
      ...(weekday ? {} : { day: "numeric" }),
      timeZone: "UTC",
    });
    const stamps = months.map((month) => format.format(dateOf({ year: 2000, month, day: dayForMonth })));
    // Both the weekday and the date sentence read the months as a list: "January and July".
    const monthList = new Intl.ListFormat(locale).format(stamps);
    return weekday
      ? t("actions.repeat.yearlyWeekday", {
          count: rule.interval,
          ordinal: ordinalName(ordinal, t),
          weekday: names[0],
          month: monthList,
        })
      : t("actions.repeat.yearlyDate", {
          count: rule.interval,
          date: monthList,
        });
  }
  return null;
}

export function repeatLine(
  value: string | undefined,
  start: string,
  t: Text,
  locale: string,
  zone = "UTC",
): string {
  if (value === undefined) return t("actions.repeat.dates");
  const rule = value && parseRRule(value);
  const description =
    rule &&
    patternLine(
      rule,
      {
        year: Number(start.slice(0, 4)),
        month: Number(start.slice(4, 6)),
        day: Number(start.slice(6, 8)),
      },
      t,
      locale,
      start,
    );
  if (!rule || !description) return t("actions.repeat.rule", { rule: value });
  if (rule.count !== null) return t("actions.repeat.count", { frequency: description, count: rule.count });
  const until = rule.until;
  if (!until) return description;
  if (until.kind === "instant") {
    // A Windows zone name is not a zone the platform formats; its IANA name is. The original zone stays as fallback.
    const zoneOfEnd = platformZoneName(zone) ?? zone;
    let date: string;
    try {
      date = dateStamp(new Date(until.epochMs), zoneOfEnd, locale);
    } catch (err) {
      // A zone the platform itself does not know: the whole rule is still readable.
      if (!(err instanceof RangeError)) throw err;
      return t("actions.repeat.rule", { rule: value });
    }
    return t("actions.repeat.until", { frequency: description, date });
  }
  const date = dateStamp(dateOf(until.kind === "date" ? until : until.wall), "UTC", locale);
  return t("actions.repeat.until", { frequency: description, date });
}

export function editScopeLine(
  repeat: string,
  changed: boolean,
  first: boolean,
  t: Text,
  movedAcross = false,
) {
  if (changed) return t(first ? "edit.changedFirstScope" : "edit.changedScope", { repeat });
  return movedAcross ? t("edit.movedAcrossScope", { repeat }) : repeat;
}

/**
 * A day of the series moved from one side of the pressed day to the other. A day is told by the date it was first on,
 * so This and following from the pressed day drops its change and its first date comes back plain.
 */
export function movedAcross(
  events: readonly {
    readonly record: Pick<CalendarEventRecord, "uid" | "recurrenceId" | "startsAt" | "calendarId">;
  }[],
  uid: string,
  pressed: string | null,
  calendarId: string,
): boolean {
  const at = Number(pressed);
  if (!pressed || !Number.isFinite(at)) return false;
  return events.some(({ record }) => {
    if (record.uid !== uid || record.calendarId !== calendarId || record.recurrenceId === "") return false;
    const first = Number(record.recurrenceId);
    const now = Date.parse(record.startsAt);
    return Number.isFinite(first) && Number.isFinite(now) && first >= at !== now >= at;
  });
}

export function EventActionQuestion({ actions }: { readonly actions: EventActions }) {
  const t = useText("calendar");
  const locale = useLocale();
  const { question, chooseScope, cancel, confirm } = actions;
  if (!question) return null;
  const { anchor, change, face, guests, scope, moveDestination, copyThenRemove } = question;
  const whom = guestNames(guests, locale, t, change.kind !== "delete");
  const length = change.kind === "resize-time";
  const when = question.when;
  const prefix =
    question.repeatRule && scope?.kind === "record"
      ? t("edit.allEvents")
      : scope?.kind === "following"
        ? t("edit.following")
        : null;
  const detail =
    change.kind === "delete"
      ? t("actions.tellsDelete", { title: face.title })
      : when
        ? t("edit.now", { when })
        : face.title;
  const limit =
    change.kind !== "delete"
      ? null
      : !question.scopes.includes("occurrence")
        ? t("actions.noSingleDelete")
        : !question.scopes.includes("following")
          ? t("actions.noFollowingDelete")
          : null;
  const options = [
    { id: "occurrence" as const, label: t("edit.onlyThisEvent"), keyHint: "1" },
    { id: "following" as const, label: t("edit.following"), keyHint: "2" },
    { id: "record" as const, label: t("edit.allEvents"), keyHint: "3" },
  ];
  return (
    <QuestionBeforeAct
      open
      anchor={anchor}
      onClose={cancel}
      cancel={t("edit.cancel")}
      {...(scope === null
        ? {
            question:
              change.kind === "delete"
                ? t("actions.deleteTitle", { title: face.title })
                : length && when
                  ? when
                  : t("actions.moveWhen", { when: when ?? face.title }),
            follows:
              limit ??
              editScopeLine(
                repeatLine(
                  question.repeatRule,
                  question.repeatStart.value,
                  t,
                  locale,
                  question.repeatStart.zone,
                ),
                change.kind !== "delete" && question.changedOccurrence,
                question.firstOccurrence,
                t,
                change.kind !== "delete" && question.movedAcross,
              ),
            scopes: options
              .filter((option) => question.scopes.includes(option.id))
              .map((option) => ({ ...option, onPress: () => chooseScope(option.id) })),
          }
        : {
            question:
              moveDestination !== undefined
                ? t(question.repeatRule ? "actions.moveAllTo" : "actions.moveToCalendar", {
                    calendar: moveDestination,
                  })
                : t("edit.tell", { guests: whom }),
            follows:
              moveDestination !== undefined
                ? copyThenRemove && guests.length > 0
                  ? t("actions.moveInvitation")
                  : guests.length > 0
                    ? t("actions.moveWithGuests", { guests: whom })
                    : face.title
                : prefix
                  ? `${prefix} · ${detail}`
                  : detail,
            answers: [
              {
                id: "send",
                label: t(
                  moveDestination !== undefined
                    ? "actions.moveConfirm"
                    : change.kind === "delete"
                      ? "actions.sendCancellation"
                      : "edit.sendUpdate",
                ),
                keyHint: "↵",
                onPress: confirm,
              },
            ],
          })}
    />
  );
}

export function CalendarRecordScope({
  anchor,
  question,
  follows,
  occurrence,
  record = true,
  onChoose,
  onClose,
}: {
  anchor: HTMLElement;
  question: string;
  follows?: string;
  occurrence: boolean;
  record?: boolean;
  onChoose: (scope: "record" | "occurrence") => void;
  onClose: () => void;
}) {
  const t = useText("calendar");
  return (
    <QuestionBeforeAct
      open
      anchor={anchor}
      question={question}
      follows={follows}
      cancel={t("edit.cancel")}
      onClose={onClose}
      scopes={[
        ...(occurrence
          ? [{ id: "occurrence", label: t("edit.onlyThisEvent"), onPress: () => onChoose("occurrence") }]
          : []),
        ...(record ? [{ id: "record", label: t("edit.allEvents"), onPress: () => onChoose("record") }] : []),
      ]}
    />
  );
}

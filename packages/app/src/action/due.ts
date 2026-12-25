import { dayValue, shortCivilDateStamp } from "@ohmail/app-logic/text/format";

/** "13 Nov": the day a letter is due, in the person's language; a day of another year names its year. */
export function dueDay(locale: string, day: string, now: Date = new Date()): string {
  const [y, m, d] = day.split("-").map(Number);
  if (!y || !m || !d) return day;
  const said = shortCivilDateStamp(day, locale);
  /* The reader's own year, read in the reader's zone: on the host's clock it can still be the
     year before, so a deadline would lose the year it needs. */
  const thisYear = Number(dayValue(now.toISOString()).slice(0, 4));
  return y === thisYear ? said : `${said} ${y}`;
}

import { shortCivilDateStamp } from "@ohmail/app-logic/text/format";

/** "13 Nov": the day a letter is due, in the person's language; a day of another year names its year. */
export function dueDay(locale: string, day: string, now: Date = new Date()): string {
  const [y, m, d] = day.split("-").map(Number);
  if (!y || !m || !d) return day;
  const said = shortCivilDateStamp(day, locale);
  return y === now.getFullYear() ? said : `${said} ${y}`;
}

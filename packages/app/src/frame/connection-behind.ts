/**
 * WHEN THE LOCAL COPY LAST SYNCED, for the behind notice. The clock alone made an eleven-day gap sound
 * like this morning, so the day is named whenever the copy is not from today in the reader's zone.
 */
import { clock, stampFullDateTime } from "@ohmail/app-logic/text/format";
import type { Locale, Text } from "../text/index.js";

/** The calendar day of an instant in a zone, as one comparable string. */
export const dayIn = (at: Date, timeZone: string): string =>
  new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(
    at,
  );

/** The notice's title: the state's own words where no readable sync time is known. */
export function behindTitle(
  asOf: string | null | undefined,
  t: Text,
  timeZone: string,
  locale: Locale,
): string {
  const at = asOf ? new Date(asOf) : null;
  if (at === null || Number.isNaN(at.getTime())) return t("connection.behind.title");
  const today = dayIn(at, timeZone) === dayIn(new Date(), timeZone);
  return t("connection.behind.asOf", {
    time: today ? clock(at, timeZone) : stampFullDateTime(at, timeZone, locale),
  });
}

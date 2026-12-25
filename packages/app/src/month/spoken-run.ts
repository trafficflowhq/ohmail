/** What a Month run's chip says to the ear: the cancelled word when it is cancelled, and the appointment's own days. */
import { clockTime, dayLong, type DaySpan, type ViewEvent } from "@ohmail/app-logic/calendar";
import type { Text } from "../text/index.js";

type Piece = { readonly item: ViewEvent; readonly startMinute: number | null };

/** A cancelled event is struck for the eye; its name says it for the ear. */
export const offLabel = (piece: Piece, t: Text, locale: string) =>
  [piece.startMinute === null ? "" : clockTime(piece.startMinute, locale), piece.item.title]
    .filter(Boolean)
    .join(" ") + `, ${t("edit.cancelled")}`;

/** A run's own days for the ear: one day, or its first and its last joined as the form joins a span. */
const spokenDays = (span: DaySpan, t: Text, locale: string, thisYear: string): string =>
  span.first === span.last
    ? dayLong(span.first, locale, thisYear)
    : `${dayLong(span.first, locale, thisYear)} ${t("create.toWord")} ${dayLong(span.last, locale, thisYear)}`;

/**
 * A run chip's name: a whole day says its day; a run over days says the appointment's own first and
 * last, whatever week draws it. The cancellation comes last.
 */
export const spokenRun = (
  piece: Piece,
  span: DaySpan | null,
  t: Text,
  locale: string,
  thisYear: string,
): string | undefined => {
  if (span === null) return piece.item.state === "off" ? offLabel(piece, t, locale) : undefined;
  const words = [piece.startMinute === null ? "" : clockTime(piece.startMinute, locale), piece.item.title]
    .filter(Boolean)
    .join(" ");
  const said = `${words}, ${spokenDays(span, t, locale, thisYear)}`;
  return piece.item.state === "off" ? `${said}, ${t("edit.cancelled")}` : said;
};

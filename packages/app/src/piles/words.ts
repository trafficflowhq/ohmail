/** When a Resurface row is back, on the reader's own calendar: today's says so, the other days as every stamp does. */
import { headStamp, readerZone, returnDayIn } from "@ohmail/app-logic/reader";
import type { Text } from "../text/index.js";

export function backStamp(iso: string, tl: Text, locale: string, now: Date): string {
  const zone = readerZone();
  const { when } = headStamp(iso, now, zone, locale, {
    yesterday: (time) => tl("stamp.yesterday", { time }),
  });
  if (when === "") return "";
  const day = returnDayIn(iso, now, zone);
  return day === "thisMorning" || day === "today" ? tl("stamp.today", { time: when }) : when;
}

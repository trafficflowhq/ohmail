import { createContext } from "react";
import { useDayClock } from "@ohmail/app-logic/session/day-clock";
import { dayValue } from "@ohmail/app-logic/text/format";

/** Today in the reader's zone: the day a dated line is read against, so a new year shows its year. */
export function useToday(zone: string): string {
  return dayValue(useDayClock(null, zone).toISOString(), zone);
}

/** The clock the mounted panes were drawn against, handed down so a letter's head moves with the day and not by its own. */
export const LetterDay = createContext<Date | null>(null);

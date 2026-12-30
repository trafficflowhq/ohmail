import { describe, expect, it } from "vitest";
import { actsOnConnection, type CalendarSyncFault } from "../src/calendar/words.js";

/** A subscribed address holds one calendar, and only the connection's word is shown: a file that is gone is said there. */

const FILE: CalendarSyncFault[] = [
  "not_found",
  "forbidden",
  "not_a_calendar",
  "too_large",
  "unreadable",
  "ended",
];

describe("a subscribed calendar whose address no longer answers with it", () => {
  it("says so on the subscription", () => {
    for (const word of FILE) expect([word, actsOnConnection(word, "ics")]).toEqual([word, true]);
  });

  it("holds back one calendar alone where an account has several", () => {
    for (const word of FILE) expect([word, actsOnConnection(word, "caldav")]).toEqual([word, false]);
  });
});

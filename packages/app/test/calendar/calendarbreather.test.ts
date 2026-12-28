/**
 * A THROTTLED CALENDAR SAYS IT ASKED FOR A PAUSE, not that it could not be reached.
 */
import { describe, expect, it } from "vitest";
import { calendarRefusalSentence } from "@ohmail/app-logic/calendar";
import eventDe from "../../messages/event.de.json" with { type: "json" };
import eventEn from "../../messages/event.en.json" with { type: "json" };

type Tree = { readonly [key: string]: string | Tree };
function said(tree: Tree, key: string): string | undefined {
  let at: string | Tree | undefined = tree;
  for (const part of key.split(".")) at = typeof at === "object" ? at[part] : undefined;
  return typeof at === "string" ? at : undefined;
}

describe("the throttled calendar's pause sentence", () => {
  it("says the calendar asked us to wait before trying again", () => {
    const key = calendarRefusalSentence("throttled");
    expect(said(eventEn.event as Tree, key)).toBe("The calendar asked us to wait before trying again.");
    expect(said(eventDe.event as Tree, key)).toBe(
      "Der Kalender hat uns gebeten, vor dem nächsten Versuch zu warten.",
    );
  });

  it("still says a failed connection could not reach the calendar", () => {
    const key = calendarRefusalSentence("connection_failed");
    expect(said(eventEn.event as Tree, key)).toBe("The calendar could not be reached.");
    expect(said(eventDe.event as Tree, key)).toBe("Der Kalender war nicht erreichbar.");
  });
});

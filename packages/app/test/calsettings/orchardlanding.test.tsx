/** @vitest-environment jsdom */
/** KEEP THE READING PLACE WHEN OPENING A SECOND CALENDAR ACCOUNT. */
import { act, cleanup, fireEvent } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { calendarAccountsPane } from "../../src/calsettings/index.js";
import { settingsPlace } from "../../src/settings/place.js";
import {
  calendarRecord,
  connectionRecord,
  mirror,
  mountFrame,
  setupPort,
  UPDATED,
} from "../calsetup/world.js";

const SAID = {
  enabledAt: UPDATED,
  secondZone: null,
  weekNumbers: false,
  dayFromMinute: null,
  dayToMinute: null,
  newEventsCalendarId: "cal-1",
};

const Body = calendarAccountsPane.Body;
const place = {
  id: "calsettings",
  body: "calsettings",
  rail: null,
  panes: { kind: "wide", Wide: ({ plan }: any) => <Body plan={plan} keysHere /> },
};

beforeEach(() => {
  Element.prototype.animate ??= () => ({ cancel() {} }) as unknown as Animation;
});
afterEach(cleanup);

describe("Calendar accounts: keep reading place", () => {
  it("scrolls the named account once on mount, not again on expand", async () => {
    const scrollCalls: (string | undefined)[] = [];
    const scroll = function (this: Element) {
      const row = this.closest("[data-calendar-account]");
      scrollCalls.push(row?.getAttribute("data-calendar-account") ?? undefined);
    };
    const original = Object.getOwnPropertyDescriptor(Element.prototype, "scrollIntoView");
    Object.defineProperty(Element.prototype, "scrollIntoView", { value: scroll, configurable: true });

    try {
      const w = mirror(SAID);
      for (const [id, label] of [
        ["conn-1", "First"],
        ["conn-2", "Second"],
        ["conn-3", "Third"],
      ] as const)
        w.put(
          "calendar_connection",
          id,
          connectionRecord({
            id,
            label,
            createdAt:
              id === "conn-1" ? UPDATED : new Date(Date.UTC(2026, 10, Number(id.slice(-1)), 8)).toISOString(),
          }),
        );
      w.put("calendar", "cal-1", calendarRecord());
      w.put("calendar", "cal-2", calendarRecord({ id: "cal-2", connectionId: "conn-1" }));
      w.put("calendar", "cal-3", calendarRecord({ id: "cal-3", connectionId: "conn-2" }));
      w.put("calendar", "cal-4", calendarRecord({ id: "cal-4", connectionId: "conn-3" }));
      mountFrame(
        "#/cal/calendars/calaccounts?account=conn-3",
        w,
        setupPort(async () => []),
        {
          entry: { places: { ...settingsPlace, calsettings: place } },
        },
      );
      await act(async () => undefined);
      await act(async () => undefined);
      expect(scrollCalls).toContain("conn-3");
      const callsBefore = scrollCalls.length;
      const conn1Head = document.querySelector('[data-calendar-account="conn-1"] .oh-accountrow-head button');
      expect(conn1Head).toBeTruthy();
      fireEvent.click(conn1Head as Element);
      await act(async () => undefined);
      const expanded = document.querySelector('[data-calendar-account="conn-1"] .oh-accountrow-head button');
      expect(expanded?.getAttribute("aria-expanded")).toBe("true");
      expect(scrollCalls.length).toBe(callsBefore);
    } finally {
      if (original) Object.defineProperty(Element.prototype, "scrollIntoView", original);
      else delete (Element.prototype as any).scrollIntoView;
    }
  });
});

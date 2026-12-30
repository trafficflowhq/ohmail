/** @vitest-environment jsdom */
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { CalendarConnectionRecord, CalendarRecord } from "@ohmail/wire";
import { CalendarAccess } from "../../src/calendar/CalendarAccess.js";
import { FrameContext, type FrameInner } from "../../src/frame/commands.js";
import { TextProvider, type Messages } from "../../src/text/index.js";
import calendarEn from "../../messages/calendar.en.json" with { type: "json" };
import calsettingsEn from "../../messages/calsettings.en.json" with { type: "json" };

const words = { ...calendarEn, ...calsettingsEn } as Messages;

const connection = {
  id: "c",
  provider: "caldav",
  label: "one",
  status: "active",
  errorCode: "provider_off",
  grantMailboxId: null,
  serverHost: null,
  consentedAt: null,
  lastSyncedAt: null,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
} as unknown as CalendarConnectionRecord;

function mount(
  connections: ReadonlyMap<string, CalendarConnectionRecord>,
  calendars: readonly CalendarRecord[] = [],
) {
  const go = vi.fn();
  const view = render(
    <FrameContext.Provider value={{ api: { commands: { go } } } as unknown as FrameInner}>
      <TextProvider locale="en" messages={words} timeZone="UTC">
        <CalendarAccess calendars={calendars} connections={connections} />
      </TextProvider>
    </FrameContext.Provider>,
  );
  return view;
}

afterEach(cleanup);

describe("a stopped first sync with no calendars", () => {
  it("shows the no-access line and the accounts link when the provider is off", () => {
    const view = mount(new Map([["c", { ...connection, errorCode: "provider_off" }]]));
    expect(view.queryByText("Your calendars are still loading.")).toBeNull();
    expect(view.getByText("You cannot add events to any of your calendars.")).toBeTruthy();
    expect(view.queryByText("Ask the person who shared this calendar for editing access.")).toBeNull();
    const link = view.getByRole("link");
    expect(link.getAttribute("href")).toBe("#/cal/calendars/calaccounts");
  });

  it("keeps saying the calendars are loading while the error code is nothing", () => {
    const view = mount(new Map([["c", { ...connection, errorCode: null }]]));
    expect(view.getByText("Your calendars are still loading.")).toBeTruthy();
    expect(view.queryByRole("link")).toBeNull();
  });
});

describe("an account that waits for its sign-in", () => {
  const waits = {
    ...connection,
    label: "",
    serverHost: "caldav.icloud.com",
    status: "reconnect",
    errorCode: "sign_in_refused",
    lastSyncedAt: "2026-01-02T00:00:00.000Z",
  } as CalendarConnectionRecord;
  const own = {
    id: "k",
    connectionId: "c",
    access: "writer",
    shown: true,
    subscribed: false,
  } as CalendarRecord;
  const askSignIn = "Sign in to iCloud again to add events.";
  const askAccess = /Ask the person who shared this calendar for editing access/;

  it("asks for the sign-in and opens that account, and sends nobody to the person who shared a calendar", () => {
    const view = mount(new Map([["c", waits]]), [own]);
    expect(view.getByText(askSignIn)).toBeTruthy();
    expect(view.queryByText(askAccess)).toBeNull();
    expect(view.getByRole("link").getAttribute("href")).toContain("account=c");
  });

  it("still asks for access where a signed-in account only shares its calendars", () => {
    const view = mount(new Map([["c", { ...waits, status: "active", errorCode: null }]]), [
      { ...own, access: "reader" },
    ]);
    expect(view.queryByText(askSignIn)).toBeNull();
    expect(view.getByText(askAccess)).toBeTruthy();
  });

  it.each([
    ["gone", new Map()],
    ["being removed", new Map([["c", { ...waits, status: "removing" } as CalendarConnectionRecord]])],
  ])(
    "asks nobody for access while the calendars of an account that is %s are still shown",
    (_, connections) => {
      const view = mount(connections, [own]);
      expect(view.getByText("You cannot add events to any of your calendars.")).toBeTruthy();
      expect(view.queryByText(askAccess)).toBeNull();
    },
  );

  it("says no sign-in would help where the waiting account's calendars are only shared for reading", () => {
    const view = mount(new Map([["c", waits]]), [{ ...own, access: "reader" }]);
    expect(view.queryByText(askSignIn)).toBeNull();
    expect(view.getByText(askAccess)).toBeTruthy();
  });
});

/** @vitest-environment jsdom */
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { CalendarConnectionRecord } from "@ohmail/wire";
import { CalendarAccess } from "../../src/calendar/CalendarAccess.js";
import { FrameContext, type FrameInner } from "../../src/frame/commands.js";
import { TextProvider, type Messages } from "../../src/text/index.js";
import calendarEn from "../../messages/calendar.en.json" with { type: "json" };

const words = calendarEn as Messages;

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

function mount(connections: ReadonlyMap<string, CalendarConnectionRecord>) {
  const go = vi.fn();
  const view = render(
    <FrameContext.Provider value={{ api: { commands: { go } } } as unknown as FrameInner}>
      <TextProvider locale="en" messages={words} timeZone="UTC">
        <CalendarAccess calendars={[]} connections={connections} />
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

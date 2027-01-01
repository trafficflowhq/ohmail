/** @vitest-environment jsdom */
/**
 * The calendar menu offers the check only where the server would answer it: an account whose sign-in ended
 * is refused there, so the menu keeps no item for it.
 */
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";
import { useRailCalendars } from "../../src/calendar/use-rail-calendars.js";

const state = vi.hoisted(() => ({
  status: "active" as string,
  check: vi.fn(),
}));

vi.mock("../../src/calsetup/index.js", async (o) => {
  const { NONE } = await import("../../src/host/index.js");
  return {
    ...o,
    useCalendarMirror: () => ({
      connections: [{ id: "c", label: "Home", provider: "google", status: state.status }],
      calendars: [{ id: "cal", connectionId: "c", name: "Work", access: "writer", shown: true }],
      tones: new Map(),
    }),
    useSetupPort: () => ({
      setCalendar: () => Promise.resolve(),
      check: state.check,
      remove: NONE,
    }),
  };
});
vi.mock("../../src/frame/commands.js", async (o) => ({
  ...o,
  useReport: () => vi.fn(),
  useFrame: () => ({ commands: {} }),
}));
vi.mock("../../src/calsettings/settings-read.js", async (o) => {
  const { NONE } = await import("../../src/host/index.js");
  return { ...o, useCalendarSettings: () => ({ save: NONE }) };
});
vi.mock("../../src/calendar/check.js", async (o) => ({ ...o, useCalendarCheck: () => null }));
vi.mock("../../src/calendar/patterns.js", async (o) => ({ ...o, useMailPatterns: () => false }));
vi.mock("../../src/text/index.js", async (o) => ({
  ...o,
  useText: () => Object.assign((key: string) => `en ${key}`, { rich: () => null, has: () => false }),
}));
vi.mock("../../src/calsettings/accounts/AccountLines.js", async (o) => ({
  ...o,
  CalendarMenu: ({ children }: { children: ReactNode }) => <div>{children}</div>,
}));

function Harness() {
  const { rows, menu } = useRailCalendars();
  return (
    <>
      <button onClick={(event) => rows[0]?.calendars[0]?.onMenu?.(event)}>menu</button>
      {menu}
    </>
  );
}

beforeEach(() => {
  state.check.mockReset();
  state.check.mockImplementation(async () => undefined);
  state.status = "active";
});
afterEach(() => cleanup());

describe("The calendar menu's check", () => {
  it("keeps no item for a calendar whose account's sign-in has ended", async () => {
    state.status = "reconnect";
    render(<Harness />);
    fireEvent.click(screen.getByRole("button", { name: "menu" }));
    expect(screen.queryByRole("menuitem", { name: "en accounts.checkNow" })).toBeNull();
    expect(screen.getByRole("menuitem", { name: "en accounts.calendarSettings" })).toBeTruthy();
  });

  it("offers the item on an active account and asks the port with both ids", async () => {
    render(<Harness />);
    fireEvent.click(screen.getByRole("button", { name: "menu" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "en accounts.checkNow" }));
    await act(async () => undefined);
    expect(state.check).toHaveBeenCalledTimes(1);
    expect(state.check).toHaveBeenCalledWith("c", "cal");
  });
});

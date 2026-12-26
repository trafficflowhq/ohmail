/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useRailCalendars } from "../../src/calendar/use-rail-calendars.js";
const state = vi.hoisted(() => ({
  locale: "en",
  report: vi.fn(),
  done: undefined as { resolve(): void; reject(reason: Error): void } | undefined,
}));

vi.mock("../../src/calsetup/index.js", async (o) => {
  const { NONE } = await import("../../src/host/index.js");
  return {
    ...o,
    useCalendarMirror: () => ({
      connections: [{ id: "c", label: "Home", provider: "google", status: "active" }],
      calendars: [{ id: "cal", connectionId: "c", name: "Work", access: "writer", shown: true }],
      tones: new Map(),
    }),
    useSetupPort: () => ({
      setCalendar: () => new Promise<void>((resolve, reject) => (state.done = { resolve, reject })),
      check: NONE,
      remove: NONE,
    }),
  };
});
vi.mock("../../src/frame/commands.js", async (o) => ({
  ...o,
  useReport: () => state.report,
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
  useText: () => {
    const at = state.locale;
    return Object.assign((key: string) => `${at} ${key}`, { rich: () => null, has: () => false });
  },
}));
vi.mock("../../src/calsettings/accounts/AccountLines.js", async (o) => ({
  ...o,
  CalendarMenu: ({ setName, close }: { setName: (name: string) => void; close: () => void }) => (
    <button
      onClick={() => {
        setName("New");
        close();
      }}
    >
      rename
    </button>
  ),
}));
function Harness() {
  const { rows, menu } = useRailCalendars();
  return (
    <>
      <button onClick={() => rows[0]?.calendars[0]?.onToggle?.(false)}>toggle</button>
      <button onClick={(event) => rows[0]?.calendars[0]?.onMenu?.(event)}>menu</button>
      {menu}
    </>
  );
}
async function rejectAfterRerender(view: ReturnType<typeof render>) {
  state.locale = "de";
  view.rerender(<Harness />);
  await act(async () => state.done?.reject(new Error("offline")));
}
describe("a calendar save that fails after the rail rerendered", () => {
  beforeEach(() => {
    state.locale = "en";
    state.report.mockReset();
    state.done = undefined;
  });
  afterEach(() => cleanup());
  it("reports the switch failure in the language on screen", async () => {
    const view = render(<Harness />);
    fireEvent.click(screen.getByRole("button", { name: "toggle" }));
    await rejectAfterRerender(view);
    expect(state.report.mock.calls).toEqual([["de notSaved"]]);
  });
  it("reports the menu rename failure in the language on screen after the menu closed", async () => {
    const view = render(<Harness />);
    fireEvent.click(screen.getByRole("button", { name: "menu" }));
    fireEvent.click(screen.getByRole("button", { name: "rename" }));
    await rejectAfterRerender(view);
    expect(state.report.mock.calls).toEqual([["de notSaved"]]);
  });
  it("reports nothing when the switch save succeeds", async () => {
    render(<Harness />);
    fireEvent.click(screen.getByRole("button", { name: "toggle" }));
    await act(async () => state.done?.resolve());
    expect(state.report).not.toHaveBeenCalled();
  });
});

/** @vitest-environment jsdom */
import { cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { KeyBinding } from "@ohmail/app-logic/keys";
import { useCalendarNavigationKeys } from "../../src/calendar/CalendarKeys.js";

const captured = vi.hoisted((): { bindings: readonly KeyBinding[] } => ({ bindings: [] }));
vi.mock("@ohmail/app-logic/keys", async (importOriginal) => {
  const real = await importOriginal<typeof import("@ohmail/app-logic/keys")>();
  return {
    ...real,
    useKeyBindings: (bindings: readonly KeyBinding[]) => {
      captured.bindings = bindings;
    },
  };
});
vi.mock("../../src/text/index.js", () => ({ useText: () => (word: string) => word }));

function mount(anchor: string, weekdaysOnly: boolean) {
  // A plain variable: it carries weekdaysOnly even before the Navigation type has that field.
  const props = {
    enabled: true,
    eventOpen: false,
    place: "week" as const,
    anchor,
    dated: true,
    panelOn: false,
    views: [],
    select: vi.fn(),
    todayNow: vi.fn(),
    agenda: vi.fn(),
    openDate: vi.fn(),
    step: vi.fn(),
    toDate: vi.fn(),
    selectDay: vi.fn(),
    weekdaysOnly,
  };
  renderHook(() => useCalendarNavigationKeys(props));
  return props.toDate as ReturnType<typeof vi.fn>;
}

function press(toDate: ReturnType<typeof vi.fn>, chord: string): void {
  const binding = captured.bindings.find((b) => b.chord === chord);
  expect(binding).toBeDefined();
  binding?.run();
}

afterEach(cleanup);

describe("the week's day keys and hidden weekend columns", () => {
  it("with weekends hidden, ArrowRight and l from Friday the 25th land on Monday the 28th", () => {
    const toDate = mount("2026-12-25", true);
    press(toDate, "ArrowRight");
    press(toDate, "l");
    expect(toDate.mock.calls).toEqual([["2026-12-28"], ["2026-12-28"]]);
  });

  it("with weekends hidden, ArrowLeft and h from Monday the 28th land on Friday the 25th", () => {
    const toDate = mount("2026-12-28", true);
    press(toDate, "ArrowLeft");
    press(toDate, "h");
    expect(toDate.mock.calls).toEqual([["2026-12-25"], ["2026-12-25"]]);
  });

  it("with weekends shown, right from Friday still walks to Saturday, as on the one-day phone week", () => {
    const toDate = mount("2026-12-25", false);
    press(toDate, "ArrowRight");
    press(toDate, "l");
    expect(toDate.mock.calls).toEqual([["2026-12-26"], ["2026-12-26"]]);
  });
});

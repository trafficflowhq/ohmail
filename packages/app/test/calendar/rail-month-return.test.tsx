/** @vitest-environment jsdom */
/**
 * THE MONTH THE RAIL WAS BROWSED TO: it stays while the same place comes back, and it is let go when the
 * picked day moves, so a day chosen again shows the month that day stands in.
 */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import calendarEn from "../../messages/calendar.en.json" with { type: "json" };
import sharedEn from "../../messages/shared.en.json" with { type: "json" };
import { CalendarMiniMonth } from "../../src/calendar/CalendarMiniMonth.js";
import { TextProvider, type Messages } from "../../src/text/index.js";

vi.mock("../../src/frame/commands.js", async (load) => {
  const real = await load<typeof import("../../src/frame/commands.js")>();
  const frame = () => ({
    host: { wires: { calendar: "none" } },
    route: { place: "week" },
    plan: { device: "desktop" },
  });
  return { ...real, useFrame: frame as unknown as typeof real.useFrame };
});

vi.mock("../../src/calendar/where.js", async (load) => {
  const real = await load<typeof import("../../src/calendar/where.js")>();
  return {
    ...real,
    useSources: (() => null) as unknown as typeof real.useSources,
    useFaces: (() => null) as unknown as typeof real.useFaces,
  };
});

const WORDS = { ...calendarEn, ...sharedEn } as unknown as Messages;
const TODAY = "2026-12-25";

function railTree(anchor: string, onPick: (day: string) => void) {
  return (
    <TextProvider locale="en" timeZone="UTC" messages={WORDS}>
      <CalendarMiniMonth anchor={anchor} today={TODAY} weekStart={0} mode="rail" onPick={onPick} />
    </TextProvider>
  );
}

/** The month the rail shows, as its grid is named. */
function heading() {
  return screen.getByRole("grid").getAttribute("aria-label");
}

afterEach(cleanup);

describe("the month the rail was browsed to", () => {
  it("stays where it was browsed while the same place comes back", () => {
    const pick = vi.fn();
    const view = render(railTree("2026-12-25", pick));
    expect(heading()).toBe("December");
    fireEvent.click(screen.getByRole("button", { name: "Next month" }));
    expect(heading()).toBe("January 2027");
    view.rerender(railTree("2026-12-25", pick));
    expect(heading()).toBe("January 2027");
    expect(pick).not.toHaveBeenCalled();
  });

  it("is let go when the picked day moves, so a day chosen again shows its own month", () => {
    const pick = vi.fn();
    const view = render(railTree("2026-12-25", pick));
    fireEvent.click(screen.getByRole("button", { name: "Next month" }));
    expect(heading()).toBe("January 2027");
    view.rerender(railTree("2026-12-26", pick));
    expect(heading()).toBe("December");
    view.rerender(railTree("2026-12-25", pick));
    expect(heading()).toBe("December");
    expect(pick).not.toHaveBeenCalled();
  });
});

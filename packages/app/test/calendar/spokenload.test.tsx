/** @vitest-environment jsdom */
/**
 * EVENT COUNT ON A BUSY DAY: the strip's day button speaks how many events stand on it, the ones
 * kept back included, and an empty day stays quiet.
 */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import calendarEn from "../../messages/calendar.en.json" with { type: "json" };
import calsearchEn from "../../messages/calsearch.en.json" with { type: "json" };
import { CalendarMiniMonth } from "../../src/calendar/CalendarMiniMonth.js";
import { TextProvider, type Messages } from "../../src/text/index.js";

const faces = vi.hoisted(() => ({
  events: Array.from({ length: 6 }, (_, i) => ({
    id: `busy-${i + 1}`,
    start: { kind: "instant", epochMs: Date.UTC(2026, 11, 23, 9 + i) },
    end: { kind: "instant", epochMs: Date.UTC(2026, 11, 23, 9 + i) + 3_600_000 },
  })),
}));

vi.mock("../../src/frame/commands.js", async (load) => {
  const real = await load<typeof import("../../src/frame/commands.js")>();
  const frame = () => ({
    host: { wires: { calendar: "none" } },
    route: { place: "week" },
    plan: { device: "phone" },
  });
  return { ...real, useFrame: frame as unknown as typeof real.useFrame };
});

vi.mock("../../src/calendar/where.js", async (load) => {
  const real = await load<typeof import("../../src/calendar/where.js")>();
  const useFaces = () => ({ events: faces.events }) as unknown as ReturnType<typeof real.useFaces>;
  return {
    ...real,
    useSources: (() => null) as unknown as typeof real.useSources,
    useFaces: useFaces as unknown as typeof real.useFaces,
  };
});

const WORDS = { ...calendarEn, ...calsearchEn } as unknown as Messages;

afterEach(cleanup);

describe("the count on a busy day", () => {
  it("the strip's day button speaks the day's events, the kept-back ones included", () => {
    render(
      <TextProvider locale="en" timeZone="UTC" messages={WORDS}>
        <CalendarMiniMonth
          anchor="2026-12-23"
          today="2026-12-25"
          weekStart={0}
          mode="strip"
          onPick={vi.fn()}
        />
      </TextProvider>,
    );
    const wednesday = screen.getByRole("button", { name: "Wednesday 23 December" });
    expect(wednesday.hasAttribute("data-busy")).toBe(true);
    expect(wednesday.getAttribute("aria-description")).toBe("6 events");
  });

  it("the empty day keeps no busy mark and no spoken note", () => {
    render(
      <TextProvider locale="en" timeZone="UTC" messages={WORDS}>
        <CalendarMiniMonth
          anchor="2026-12-23"
          today="2026-12-25"
          weekStart={0}
          mode="strip"
          onPick={vi.fn()}
        />
      </TextProvider>,
    );
    const thursday = screen.getByRole("button", { name: "Thursday 24 December" });
    expect(thursday.hasAttribute("data-busy")).toBe(false);
    expect(thursday.getAttribute("aria-description")).toBeNull();
  });
});

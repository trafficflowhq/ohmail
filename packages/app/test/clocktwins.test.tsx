/** @vitest-environment jsdom */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { TodayRow } from "@ohmail/app-logic/calendar/beside";
import { TodayList } from "@ohmail/ui/calendar";
import { useRowOf } from "../src/calmail/parts.js";
import { TextProvider, type Messages } from "../src/text/index.js";
import calendarEn from "../messages/calendar.en.json" with { type: "json" };
import calmailEn from "../messages/calmail.en.json" with { type: "json" };

vi.mock("../src/frame/commands.js", async (load) => {
  const real = await load<typeof import("../src/frame/commands.js")>();
  return {
    ...real,
    useFrame: () => ({ commands: {} }) as unknown as ReturnType<typeof real.useFrame>,
  };
});

const WORDS: Messages = { ...calmailEn, ...calendarEn };

/** An ongoing meeting; the hour is its start, the description must say so. */
const ongoing = (id: string, startMinute: number, toAnswer = false, now = true): TodayRow => ({
  id,
  ref: { event: id, occurrence: null, day: "2026-12-28" },
  title: "Review",
  hue: "neutral",
  day: "2026-12-28",
  startMinute,
  allDay: false,
  now,
  toAnswer,
});

function renderToday(rows: readonly TodayRow[]) {
  function Inside() {
    const rowOf = useRowOf();
    return <TodayList kind="today" label="Today" rows={rows.map((row) => rowOf(row, false))} />;
  }
  return render(
    <TextProvider locale="en" messages={WORDS} timeZone="UTC">
      <Inside />
    </TextProvider>,
  );
}

/** The hidden words the row's describedby points at, or null. */
function describedBy(button: HTMLElement): string | null {
  const id = button.getAttribute("aria-describedby");
  return id === null ? null : (document.getElementById(id)?.textContent ?? null);
}

afterEach(cleanup);

describe("two ongoing meetings in Today tell their starts apart", () => {
  it("describes each ongoing row with its start time", () => {
    renderToday([ongoing("first", 540), ongoing("second", 600)]);
    const buttons = screen.getAllByRole("button", { name: "now Review" });
    expect(buttons).toHaveLength(2);
    expect(describedBy(buttons[0] as HTMLElement)).toBe("Start time 09:00");
    expect(describedBy(buttons[1] as HTMLElement)).toBe("Start time 10:00");
  });

  it("joins the tag behind the start and says nothing when neither stands", () => {
    renderToday([ongoing("first", 540, true), ongoing("second", 600)]);
    const buttons = screen.getAllByRole("button", { name: "now Review" });
    expect(describedBy(buttons[0] as HTMLElement)).toBe("Start time 09:00 · To answer");
    cleanup();

    renderToday([ongoing("only", 540, false, false)]);
    const plain = screen.getByRole("button", { name: /Review/ });
    expect(describedBy(plain as HTMLElement)).toBeNull();
    expect(plain.textContent).toContain("09:00");
  });
});

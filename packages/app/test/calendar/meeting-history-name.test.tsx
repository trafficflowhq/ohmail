/** @vitest-environment jsdom */
/**
 * THE LETTERS ON AN EVENT CARD: a letter whose subject is blank or only whitespace gets the fallback name
 * "Open the letter", and a letter with a real subject keeps its subject on its button.
 */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { CalendarEventFace } from "../../src/calendar/faces.js";
import { useEventCardRows } from "../../src/calendar/event-card-rows.js";
import type { useEventLetters } from "../../src/calendar/use-event-letters.js";
import { NONE, type HostContract } from "../../src/host/index.js";
import { TextProvider, useText, type Messages } from "../../src/text/index.js";
import calendarEn from "../../messages/calendar.en.json" with { type: "json" };

type Links = ReturnType<typeof useEventLetters>["links"];

const WORDS = calendarEn as unknown as Messages;

const event = { id: "a", recordId: "a" } as unknown as CalendarEventFace;
const host = { wires: { calendar: NONE } } as unknown as HostContract;

const opens = [vi.fn(), vi.fn(), vi.fn()];
const links = [
  { id: "one", subject: "   ", open: opens[0] },
  { id: "two", subject: "Agenda", open: opens[1] },
  { id: "three", subject: "\t", open: opens[2] },
] as unknown as Links;

function History() {
  const t = useText("calendar");
  const rows = useEventCardRows(event, host, t, links);
  return <>{rows.at(-1)?.children}</>;
}

function draw() {
  render(
    <TextProvider locale="en" timeZone="UTC" messages={WORDS}>
      <History />
    </TextProvider>,
  );
}

afterEach(cleanup);

describe("the letter buttons on an event card", () => {
  it("names the buttons of blank subjects with the fallback word", () => {
    draw();
    expect(screen.getAllByRole("button", { name: "Open the letter" })).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: "1 more" }));
    expect(screen.getAllByRole("button", { name: "Open the letter" })).toHaveLength(2);
    const fallbacks = screen.getAllByRole("button", { name: "Open the letter" });
    fireEvent.click(fallbacks[1]!);
    expect(opens[2]).toHaveBeenCalledTimes(1);
    expect(opens[0]).not.toHaveBeenCalled();
    expect(opens[1]).not.toHaveBeenCalled();
  });

  it("keeps a real subject on its own button", () => {
    draw();
    fireEvent.click(screen.getByRole("button", { name: "Agenda" }));
    expect(opens[1]).toHaveBeenCalledTimes(1);
  });
});

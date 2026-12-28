/** @vitest-environment jsdom */
/**
 * Focus stays inside the letter history when the list shrinks: while a control inside the history
 * had focus, a re-render that takes it away hands the place to a replacement button inside it.
 */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { CalendarEventFace } from "../../src/calendar/faces.js";
import { useEventCardRows } from "../../src/calendar/event-card-rows.js";
import type { useEventLetters } from "../../src/calendar/use-event-letters.js";
import { NONE, type HostContract } from "../../src/host/index.js";
import { TextProvider, useText, type Messages } from "../../src/text/index.js";
import calendarEn from "../../messages/calendar.en.json" with { type: "json" };

type Links = ReturnType<typeof useEventLetters>["links"];

const WORDS_EN = calendarEn as unknown as Messages;

const event = { id: "a", recordId: "a" } as unknown as CalendarEventFace;
const host = { wires: { calendar: NONE } } as unknown as HostContract;

function History({ links }: { links: Links }) {
  const t = useText("calendar");
  const rows = useEventCardRows(event, host, t, links);
  return <>{rows.at(-1)?.children}</>;
}

function linksOf(opens: Array<() => void>, subjects: string[]): Links {
  return opens.map((open, i) => ({ id: `letter-${i}`, subject: subjects[i], open })) as unknown as Links;
}

function draw(links: Links) {
  const view = render(
    <TextProvider locale="en" timeZone="UTC" messages={WORDS_EN}>
      <History links={links} />
    </TextProvider>,
  );
  return (next: Links) =>
    view.rerender(
      <TextProvider locale="en" timeZone="UTC" messages={WORDS_EN}>
        <History links={next} />
      </TextProvider>,
    );
}

afterEach(cleanup);

describe("keyboard focus in the letter history", () => {
  it("moves focus to a remaining letter when the shrink takes the focused button away", () => {
    const opens = [vi.fn(), vi.fn(), vi.fn()];
    const change = draw(linksOf(opens, ["Cedar", "Birch", "Alder"]));
    screen.getByRole("button", { name: "1 more" }).focus();
    expect(document.activeElement?.textContent).toBe("1 more");
    change(linksOf(opens.slice(0, 2), ["Cedar", "Birch"]));
    expect(screen.getByRole("button", { name: "Cedar" })).toBe(document.activeElement);
    for (const open of opens) expect(open).not.toHaveBeenCalled();
  });

  it("keeps focus on a letter that stays when the list shrinks", () => {
    const opens = [vi.fn(), vi.fn(), vi.fn()];
    const change = draw(linksOf(opens, ["Cedar", "Birch", "Alder"]));
    const second = screen.getByRole("button", { name: "Birch" });
    second.focus();
    change(linksOf(opens.slice(0, 2), ["Cedar", "Birch"]));
    expect(screen.getByRole("button", { name: "Birch" })).toBe(second);
    expect(document.activeElement).toBe(second);
  });
});

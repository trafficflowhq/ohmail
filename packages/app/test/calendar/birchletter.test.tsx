/** @vitest-environment jsdom */
/**
 * The keyboard stays on the same meeting letter when a newer one arrives: the history is expanded,
 * the person reads a letter, a new letter prepends the list, and focus must stay on the same button.
 */
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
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
  return opens.map((open, i) => ({ id: subjects[i], subject: subjects[i], open })) as unknown as Links;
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

describe("the keyboard stays on the same letter", () => {
  it("stays on the letter a new arrival pushed down the list", () => {
    const opens = { cedar: vi.fn(), birch: vi.fn(), oak: vi.fn() };
    const change = draw(linksOf([opens.cedar, opens.birch, opens.oak], ["Cedar", "Birch", "Oak"]));
    fireEvent.click(screen.getByRole("button", { name: "1 more" }));
    const birch = screen.getByRole("button", { name: "Birch" });
    birch.focus();
    expect(document.activeElement).toBe(birch);
    const pine = vi.fn();
    change(
      linksOf([pine], ["Pine"]).concat(
        linksOf([opens.cedar, opens.birch, opens.oak], ["Cedar", "Birch", "Oak"]),
      ),
    );
    expect(screen.getByRole("button", { name: "Birch" })).toBe(birch);
    expect(document.activeElement).toBe(birch);
    fireEvent.click(birch);
    expect(opens.birch).toHaveBeenCalledTimes(1);
    expect(opens.cedar).not.toHaveBeenCalled();
    expect(opens.oak).not.toHaveBeenCalled();
    expect(pine).not.toHaveBeenCalled();
  });

  it("stays on the letter when the newest one leaves the list", () => {
    const opens = { pine: vi.fn(), cedar: vi.fn(), birch: vi.fn(), oak: vi.fn() };
    const change = draw(
      linksOf([opens.pine, opens.cedar, opens.birch, opens.oak], ["Pine", "Cedar", "Birch", "Oak"]),
    );
    fireEvent.click(screen.getByRole("button", { name: "2 more" }));
    const birch = screen.getByRole("button", { name: "Birch" });
    birch.focus();
    change(linksOf([opens.cedar, opens.birch, opens.oak], ["Cedar", "Birch", "Oak"]));
    expect(screen.getByRole("button", { name: "Birch" })).toBe(birch);
    expect(document.activeElement).toBe(birch);
    const history = document.querySelector(".cal-event-letter-history");
    expect(history).not.toBeNull();
    const names = within(history as HTMLElement)
      .getAllByRole("button")
      .map((button) => button.textContent);
    expect(names).toEqual(["Cedar", "Birch", "Show fewer", "Oak"]);
  });
});

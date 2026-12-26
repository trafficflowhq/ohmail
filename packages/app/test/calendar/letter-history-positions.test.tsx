/** @vitest-environment jsdom */
/**
 * The position in the history said beside each letter button: with more than one letter, each button
 * carries the position of its letter as its description, and only the button asked for opens its letter.
 */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { CalendarEventFace } from "../../src/calendar/faces.js";
import { useEventCardRows } from "../../src/calendar/event-card-rows.js";
import type { useEventLetters } from "../../src/calendar/use-event-letters.js";
import { NONE, type HostContract } from "../../src/host/index.js";
import { TextProvider, useText, type Messages } from "../../src/text/index.js";
import calendarEn from "../../messages/calendar.en.json" with { type: "json" };
import calendarDe from "../../messages/calendar.de.json" with { type: "json" };

type Links = ReturnType<typeof useEventLetters>["links"];

const WORDS_EN = calendarEn as unknown as Messages;
const WORDS_DE = calendarDe as unknown as Messages;

const event = { id: "a", recordId: "a" } as unknown as CalendarEventFace;
const host = { wires: { calendar: NONE } } as unknown as HostContract;

function draw(words: Messages, links: Links, locale: string) {
  function History() {
    const t = useText("calendar");
    const rows = useEventCardRows(event, host, t, links);
    return <>{rows.at(-1)?.children}</>;
  }
  render(
    <TextProvider locale={locale} timeZone="UTC" messages={words}>
      <History />
    </TextProvider>,
  );
}

const threeReviews = (opens: Array<() => void>) =>
  opens.map((open, i) => ({ id: `letter-${i}`, subject: "Review", open })) as unknown as Links;

afterEach(cleanup);

describe("the position said beside each letter button", () => {
  it("tells three Review buttons apart in English", () => {
    const opens = [vi.fn(), vi.fn(), vi.fn()];
    draw(WORDS_EN, threeReviews(opens), "en");
    expect(screen.getByRole("button", { name: "Review", description: "1 of 3" })).toBeDefined();
    fireEvent.click(screen.getByRole("button", { name: "1 more" }));
    fireEvent.click(screen.getByRole("button", { name: "Review", description: "3 of 3" }));
    expect(opens[2]).toHaveBeenCalledTimes(1);
    expect(opens[0]).not.toHaveBeenCalled();
    expect(opens[1]).not.toHaveBeenCalled();
  });

  it("tells three Review buttons apart in German", () => {
    const opens = [vi.fn(), vi.fn(), vi.fn()];
    draw(WORDS_DE, threeReviews(opens), "de");
    expect(screen.getByRole("button", { name: "Review", description: "1 von 3" })).toBeDefined();
    fireEvent.click(screen.getByRole("button", { name: "1 weitere" }));
    fireEvent.click(screen.getByRole("button", { name: "Review", description: "3 von 3" }));
    expect(opens[2]).toHaveBeenCalledTimes(1);
    expect(opens[0]).not.toHaveBeenCalled();
    expect(opens[1]).not.toHaveBeenCalled();
  });

  it("leaves a lone letter button without a position", () => {
    const opens = [vi.fn()];
    draw(WORDS_EN, threeReviews(opens).slice(0, 1), "en");
    expect(screen.getByRole("button", { name: "Review" }).getAttribute("aria-describedby")).toBeNull();
  });
});

/**
 * WHAT THE TEST ASKS: a meeting link copy that fails says so in the language on screen,
 * and a copy that works says only that it succeeded.
 */
/** @vitest-environment jsdom */
import { cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { TextProvider, type Locale } from "../../src/text/index.js";
import { useEventCall } from "../../src/calendar/event-call.js";
import type { CalendarEventFace } from "../../src/calendar/faces.js";
import calendarEn from "../../messages/calendar.en.json" with { type: "json" };
import calendarDe from "../../messages/calendar.de.json" with { type: "json" };

const report = vi.hoisted(() => vi.fn());
const copy = vi.hoisted(() => vi.fn());
const host = vi.hoisted(() => ({
  wires: {
    calendar: {
      events: () => [
        {
          record: {
            id: "one",
            calendarId: "c",
            status: "confirmed",
            heldBack: false,
            callLink: "https://example.test/join",
          },
        },
      ],
    },
  },
  engine: { store: { entries: () => [{ entity: { id: "c", shown: true, access: "owner" } }] } },
  features: { reader: { copy: (href: string) => copy(href) } },
}));

vi.mock("../../src/frame/commands.js", () => ({ useReport: () => report, useFrame: () => ({ host }) }));

function Probe() {
  const call = useEventCall({ recordId: "one" } as CalendarEventFace);
  return (
    <button type="button" onClick={() => call?.copy?.onPress()}>
      {call?.copy?.label ?? "none"}
    </button>
  );
}

function tree(locale: Locale) {
  return (
    <TextProvider locale={locale} messages={locale === "de" ? calendarDe : calendarEn} timeZone="UTC">
      <Probe />
    </TextProvider>
  );
}

afterEach(() => {
  cleanup();
  report.mockClear();
  copy.mockReset();
});

it("says the link could not be copied when the copy returns false", async () => {
  copy.mockResolvedValue(false);
  const view = render(tree("en"));
  fireEvent.click(view.getByRole("button"));
  await vi.waitFor(() => expect(report).toHaveBeenCalledWith("Couldn’t copy the link. Try again."));
  expect(report).toHaveBeenCalledTimes(1);
});

it("says the link could not be copied in German when the copy fails, and only the success when it works", async () => {
  copy.mockRejectedValue(new Error("clipboard blocked"));
  const view = render(tree("de"));
  fireEvent.click(view.getByRole("button"));
  await vi.waitFor(() =>
    expect(report).toHaveBeenCalledWith("Der Link ließ sich nicht kopieren. Versuche es erneut."),
  );
  expect(report).toHaveBeenCalledTimes(1);

  cleanup();
  report.mockClear();
  copy.mockReset();
  copy.mockResolvedValue(true);
  const second = render(tree("en"));
  fireEvent.click(second.getByRole("button"));
  await vi.waitFor(() => expect(report).toHaveBeenCalledWith("Copied"));
  expect(report).toHaveBeenCalledTimes(1);
});

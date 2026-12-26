/**
 * WHAT THE TEST ASKS: a copied meeting link is confirmed in the language on screen when the copy finishes,
 * not the language held when the press began.
 */
/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { TextProvider, type Locale } from "../../src/text/index.js";
import { useEventCall } from "../../src/calendar/event-call.js";
import type { CalendarEventFace } from "../../src/calendar/faces.js";
import calendarEn from "../../messages/calendar.en.json" with { type: "json" };
import calendarDe from "../../messages/calendar.de.json" with { type: "json" };

const report = vi.hoisted(() => vi.fn());
const host = vi.hoisted(() => {
  const settles: ((copied: boolean) => void)[] = [];
  return {
    settles,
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
    features: {
      reader: {
        copy: () =>
          new Promise<boolean>((resolve) => {
            settles.push(resolve);
          }),
      },
    },
  };
});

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
  host.settles.length = 0;
});

it("confirms the copy in the language now on screen", async () => {
  const view = render(tree("en"));
  expect(view.getByRole("button").textContent).toBe("Copy");
  fireEvent.click(view.getByRole("button"));
  view.rerender(tree("de"));
  expect(view.getByRole("button").textContent).toBe("Kopieren");
  await act(async () => {
    host.settles.pop()?.(true);
    await Promise.resolve();
  });
  await vi.waitFor(() => expect(report).toHaveBeenCalledWith("Kopiert"));
  expect(report).toHaveBeenCalledTimes(1);
});

it("still confirms a successful copy in the language of the press", async () => {
  const view = render(tree("en"));
  fireEvent.click(view.getByRole("button"));
  await act(async () => {
    host.settles.pop()?.(true);
    await Promise.resolve();
  });
  await vi.waitFor(() => expect(report).toHaveBeenCalledWith("Copied"));
  expect(report).toHaveBeenCalledTimes(1);
});

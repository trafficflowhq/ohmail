/**
 * WHAT THE TEST ASKS: a later letter of the organizer that cancels takes away the join offer,
 * on the face as it stands and as the views draw it, while the stored record still says confirmed;
 * a letter that only updates keeps the offer.
 */
/** @vitest-environment jsdom */
import { renderHook, cleanup } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { TextProvider } from "../../src/text/index.js";
import { useEventCall } from "../../src/calendar/event-call.js";
import { asLetterSays } from "../../src/calendar/later-letters.js";
import type { CalendarEventFace } from "../../src/calendar/faces.js";
import calendarEn from "../../messages/calendar.en.json" with { type: "json" };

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

function wrapper({ children }: { children: ReactNode }) {
  return (
    <TextProvider locale="en" messages={calendarEn} timeZone="UTC">
      {children}
    </TextProvider>
  );
}

function face(cancelled: boolean, text: string) {
  return {
    recordId: "one",
    letter: { id: "m", cancelled, text },
  } as CalendarEventFace;
}

afterEach(() => {
  cleanup();
  report.mockClear();
  copy.mockReset();
});

it("offers no join when the letter says cancelled, on the face and as drawn", () => {
  const cancelled = face(true, "Cancelled");
  const raw = renderHook(({ item }) => useEventCall(item), {
    wrapper,
    initialProps: { item: cancelled },
  });
  expect(raw.result.current).toBeNull();
  const drawn = renderHook(({ item }) => useEventCall(item), {
    wrapper,
    initialProps: { item: asLetterSays(cancelled) },
  });
  expect(drawn.result.current).toBeNull();
});

it("keeps the join offer when the letter says the meeting was updated", () => {
  const view = renderHook(({ item }) => useEventCall(item), {
    wrapper,
    initialProps: { item: face(true, "Cancelled") },
  });
  expect(view.result.current).toBeNull();
  view.rerender({ item: face(false, "Updated") });
  expect(view.result.current?.join?.href).toBe("https://example.test/join");
  expect(view.result.current?.copy).toBeDefined();
});

/** @vitest-environment jsdom */
/**
 * The letter link on the open found card names itself: a subject with words becomes the button's name; a subject
 * of only spaces or nothing becomes the generic open-the-letter name.
 */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ComponentProps } from "react";
import { FromMailReading } from "../../src/frommail/FromMailReading.js";

const { letter } = vi.hoisted(() => ({
  letter: { subject: "   " as string, open: vi.fn() },
}));

vi.mock("../../src/frame/commands.js", () => ({
  useFrame: () => ({ host: { wires: { calendar: {} } }, commands: {} }),
}));
vi.mock("../../src/frommail/use-found.js", () => ({
  useFound: () => ({
    rows: [{ id: "a", alreadyOn: null, sourceWords: null }],
    today: "2026-12-27",
    target: null,
    toneOf: () => null,
    onCalendar: () => null,
  }),
  useAdd: () => ({}),
  useDismissFound: () => () => undefined,
}));
vi.mock("../../src/calendar/use-event-placement.js", () => ({ useEventPlacement: () => null }));
vi.mock("../../src/calendar/use-place-suggestions.js", () => ({ useMaps: () => null }));
vi.mock("../../src/calendar/use-event-letters.js", () => ({
  useCalendarLetter: () => ({ subject: letter.subject, open: letter.open }),
}));
vi.mock("../../src/invitations/index.js", () => ({ whenOf: () => "" }));
vi.mock("../../src/text/index.js", () => ({
  useLocale: () => "en",
  useText: () => (word: string) => word,
}));
vi.mock("@ohmail/ui/calendar", () => ({
  EventCard: ({ rows }: { rows: { link?: { label: string; onPress?: () => void } }[] }) => (
    <button type="button" onClick={() => rows[0]?.link?.onPress?.()}>
      {rows[0]?.link?.label}
    </button>
  ),
  AnswerSwitch: () => null,
  EventBridge: () => null,
}));
vi.mock("@ohmail/ui/mail", () => ({
  ActionPanel: () => null,
  BlankColumn: () => null,
  Sheet: () => null,
}));

const props = {
  route: { place: "frommail", open: "a" },
  plan: { device: "phone" },
} as unknown as ComponentProps<typeof FromMailReading>;

beforeEach(() => {
  letter.subject = "   ";
  letter.open.mockClear();
});
afterEach(cleanup);

describe("the letter link on the open found card", () => {
  it("names the button with the generic name when the subject is blank", () => {
    render(<FromMailReading {...props} />);
    fireEvent.click(screen.getByRole("button", { name: "actions.openLetter" }));
    expect(letter.open).toHaveBeenCalledTimes(1);
  });

  it("keeps a subject with words as it came, spaces included", () => {
    letter.subject = " Lunch ";
    render(<FromMailReading {...props} />);
    expect(screen.getByRole("button").textContent).toBe(" Lunch ");
    cleanup();
  });
});

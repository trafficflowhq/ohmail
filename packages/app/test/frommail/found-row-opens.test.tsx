/** @vitest-environment jsdom */
/**
 * The found row opens under the name a reader hears — the title, the hours and the letter's words — and the Add
 * stays a button of its own. With no calendar to write to, the open name does not change and no Add is drawn.
 */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ComponentProps } from "react";
import { FromMailList } from "../../src/frommail/FromMailList.js";

const { go, add, box } = vi.hoisted(() => ({
  go: vi.fn(),
  add: vi.fn(),
  box: {
    rows: [
      {
        id: "r",
        messageId: "m",
        mailboxId: "mb",
        title: "Train",
        day: "2026-12-26",
        when: { kind: "zoned", value: "20261226T100000", zone: "Europe/Zurich" },
        place: null,
        sourceWords: "Basel",
        fields: {},
        alreadyOn: null,
      },
    ],
    today: "2026-12-26",
    target: null as { id: string; name: string } | null,
    choices: [] as { id: string; name: string }[],
    toneOf: () => null,
    onCalendar: () => null,
  },
}));

vi.mock("../../src/frame/commands.js", () => ({
  useFrame: () => ({ host: { wires: { calendar: {} } }, commands: { go } }),
}));
vi.mock("../../src/frommail/use-found.js", () => ({
  useFound: () => box,
  useAdd: () => ({ busy: false, add }),
}));
vi.mock("../../src/calendar/use-new-event.js", () => ({ useNewEvent: () => undefined }));
vi.mock("../../src/invitations/index.js", () => ({ whenOf: () => "10:00" }));
vi.mock("../../src/calendar/row-stop.js", () => ({ useCalendarHold: () => undefined }));
vi.mock("../../src/text/index.js", () => ({
  useLocale: () => "en",
  useText: () => (word: string) => (word === "add" ? "Add" : word),
}));

const props = {
  route: { place: "frommail" },
  plan: { device: "desktop", rail: "side" },
} as unknown as ComponentProps<typeof FromMailList>;

afterEach(cleanup);
beforeEach(() => {
  go.mockClear();
  add.mockClear();
  box.target = { id: "c", name: "Home" };
});

describe("the found row in From mail", () => {
  it("opens under its own name, and the Add adds nothing of the open", () => {
    render(<FromMailList {...props} />);
    const open = screen.getByRole("button", { name: "Train 10:00 Basel" });
    expect(screen.getByRole("button", { name: "Add" })).not.toBe(open);
    fireEvent.click(open);
    expect(go).toHaveBeenCalledWith({ place: "frommail", open: "r" });
    expect(add).not.toHaveBeenCalled();
  });

  it("with no calendar, the open name stays and no Add is drawn", () => {
    box.target = null;
    render(<FromMailList {...props} />);
    expect(screen.getByRole("button", { name: "Train 10:00 Basel" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Add" })).toBeNull();
  });
});

/** @vitest-environment jsdom */
/** Each action of a found event says which event it acts on: the Add carries the row's words as its description. */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ComponentProps } from "react";
import { FromMailList } from "../../src/frommail/FromMailList.js";

const { go, event, add, box } = vi.hoisted(() => ({
  go: vi.fn(),
  event: vi.fn(),
  add: vi.fn(),
  box: {
    rows: [
      {
        id: "r",
        messageId: "m-one",
        mailboxId: "mb",
        title: "Train",
        day: "2026-12-26",
        when: { kind: "zoned", value: "20261226T100000", zone: "Europe/Zurich" },
        place: null,
        sourceWords: "Basel",
        fields: {},
        alreadyOn: null as string | null,
      },
      {
        id: "s",
        messageId: "m-two",
        mailboxId: "mb",
        title: "Lunch",
        day: "2026-12-26",
        when: { kind: "zoned", value: "20261226T100000", zone: "Europe/Zurich" },
        place: null,
        sourceWords: "Basel",
        fields: {},
        alreadyOn: null as string | null,
      },
    ],
    today: "2026-12-26",
    target: { id: "c", name: "Home" } as { id: string; name: string } | null,
    choices: [] as { id: string; name: string }[],
    toneOf: () => "neutral",
    onCalendar: () => null,
  },
}));

vi.mock("../../src/frame/commands.js", () => ({
  useFrame: () => ({ host: { wires: { calendar: {} } }, commands: { go, event } }),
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

const desktop = {
  route: { place: "frommail" },
  plan: { device: "desktop", rail: "side" },
} as unknown as ComponentProps<typeof FromMailList>;
const phone = {
  route: { place: "frommail" },
  plan: { device: "phone", rail: "side" },
} as unknown as ComponentProps<typeof FromMailList>;
const devices = [
  ["desktop", desktop],
  ["phone", phone],
] as const;
afterEach(cleanup);
beforeEach(() => {
  go.mockClear();
  event.mockClear();
  add.mockClear();
  box.target = { id: "c", name: "Home" };
  box.rows[0].alreadyOn = null;
  box.rows[1].alreadyOn = null;
});

describe("which event an action acts on", () => {
  it.each(devices)("on %s each Add is described by its own row's words", (_device, props) => {
    render(<FromMailList {...props} />);
    expect(screen.getByRole("button", { name: "Add", description: "Train 10:00 Basel" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Add", description: "Lunch 10:00 Basel" })).toBeTruthy();
  });
  it("the row on a calendar tells its show, and Add adds only its own row", () => {
    box.rows[1].alreadyOn = "e-two";
    render(<FromMailList {...desktop} />);
    expect(screen.getByRole("button", { name: "show", description: "Lunch 10:00 onCalendar" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Train 10:00 Basel" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Add", description: "Train 10:00 Basel" }));
    expect(add).toHaveBeenCalledTimes(1);
    expect(add).toHaveBeenCalledWith([box.rows[0]], "c");
  });
});

/** @vitest-environment jsdom */
/** A phone Add for all answers from the reading that printed each row's calendar, not one a later window changed. */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ComponentProps } from "react";
import { FromMailList } from "../../src/frommail/FromMailList.js";

const { go, event, add, box } = vi.hoisted(() => {
  const row = (id: string, title: string) => ({
    id,
    messageId: `m-${id}`,
    mailboxId: "mb",
    title,
    day: "2026-12-26",
    when: { kind: "zoned" as const, value: "20261226T100000", zone: "Europe/Zurich" },
    place: null,
    sourceWords: "Bern",
    fields: {},
    alreadyOn: null as string | null,
  });
  return {
    go: vi.fn(),
    event: vi.fn(),
    add: vi.fn(),
    box: {
      rows: [row("a", "Opening"), row("b", "Fair")],
      today: "2026-12-26",
      target: { id: "home", name: "Home" },
      choices: [
        { id: "home", name: "Home" },
        { id: "work", name: "Work" },
      ],
      toneOf: () => "neutral",
      onCalendar: () => null,
    },
  };
});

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
vi.mock("../../src/calendar/DraftCalendarMenu.js", async () => {
  const { createElement } = await import("react");
  return {
    DraftCalendarMenu: ({ choose }: { choose: (id: string) => void }) =>
      createElement("button", { onClick: () => choose("work") }, "pick work"),
  };
});

const phone = {
  route: { place: "frommail" },
  plan: { device: "phone", rail: "side" },
} as unknown as ComponentProps<typeof FromMailList>;

afterEach(cleanup);
beforeEach(() => {
  go.mockClear();
  event.mockClear();
  add.mockClear();
});

const pickWorkOnSecond = () => {
  render(<FromMailList {...phone} />);
  fireEvent.click(screen.getAllByRole("button", { name: "goesToCalendar" })[1]!);
  fireEvent.click(screen.getByRole("button", { name: "pick work" }));
  fireEvent.click(screen.getByRole("button", { name: "addAll" }));
  return add.mock.calls[0]!;
};

describe("phone add for all keeps the calendar each row showed", () => {
  it("answers from the press's reading when another window changed the default", () => {
    const [rows, destination] = pickWorkOnSecond();
    const onlyHome = { ...box, choices: [{ id: "home", name: "Home" }] };
    const defaultWork = { ...box, target: { id: "work", name: "Work" } };
    expect(destination(rows[1], onlyHome)).toBe("work");
    expect(destination(rows[0], defaultWork)).toBe("home");
  });

  it("answers from the shown reading for both rows", () => {
    const [rows, destination] = pickWorkOnSecond();
    expect(destination(rows[0], box)).toBe("home");
    expect(destination(rows[1], box)).toBe("work");
  });
});

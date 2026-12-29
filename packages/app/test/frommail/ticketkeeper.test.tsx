/** @vitest-environment jsdom */
/** On the phone a repeated calendar name is told apart by the account that will receive the pick, in the hidden label. */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ComponentProps } from "react";
import { FromMailList } from "../../src/frommail/FromMailList.js";
import { calendarOwners } from "../../src/calendar/calendar-owners.js";

const { go, event, add, box } = vi.hoisted(() => {
  const row = {
    id: "a",
    messageId: "m-a",
    mailboxId: "mb",
    title: "Train",
    day: "2026-12-26",
    when: { kind: "zoned" as const, value: "20261226T100000", zone: "Europe/Zurich" },
    place: null,
    sourceWords: "Bern",
    fields: {},
    alreadyOn: null as string | null,
  };
  return {
    go: vi.fn(),
    event: vi.fn(),
    add: vi.fn(),
    box: {
      rows: [row],
      today: "2026-12-26",
      target: { id: "home", name: "Calendar" },
      choices: [
        { id: "home", name: "Calendar", connectionId: "conn-home" },
        { id: "work", name: "Calendar", connectionId: "conn-work" },
      ],
      labels: { "conn-home": "Home", "conn-work": "Office" } as Record<string, string>,
      toneOf: () => "neutral",
      onCalendar: () => null,
      owners: undefined as Map<string, string> | undefined,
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
  box.choices = [
    { id: "home", name: "Calendar", connectionId: "conn-home" },
    { id: "work", name: "Calendar", connectionId: "conn-work" },
  ];
  box.owners = undefined;
});

const description = (name: string) => {
  const button = screen.getAllByRole("button", { name })[0]!;
  return document.getElementById(button.getAttribute("aria-describedby") ?? "")?.textContent;
};
describe("a repeated calendar name tells which account receives the pick", () => {
  it("names the account in both descriptions and follows the choice", () => {
    box.owners = calendarOwners(box.choices, (connectionId) => box.labels[connectionId]);
    render(<FromMailList {...phone} />);
    expect(description("goesToCalendar")).toBe("Train 10:00 Bern · Home");
    expect(description("Add")).toBe("Train 10:00 Bern · Home");
    fireEvent.click(screen.getByRole("button", { name: "goesToCalendar" }));
    fireEvent.click(screen.getByRole("button", { name: "pick work" }));
    expect(description("goesToCalendar")).toBe("Train 10:00 Bern · Office");
    expect(description("Add")).toBe("Train 10:00 Bern · Office");
  });

  it("keeps the label as it is when there is only one choice", () => {
    box.choices = [{ id: "home", name: "Calendar", connectionId: "conn-home" }];
    render(<FromMailList {...phone} />);
    expect(description("goesToCalendar")).toBe("Train 10:00 Bern");
    expect(description("Add")).toBe("Train 10:00 Bern");
  });
});

/**
 * While Add is busy, the receipt's add button says it cannot take another meeting and a press adds nothing; once Add
 * is free again the same button adds the row into the ticket's calendar.
 */
/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { letter } from "../reader/support/fake-mail.js";
import { ReceiptEvents, useReceiptEventRows } from "../../src/stream/ReceiptEvents.js";

const data = vi.hoisted(() => ({
  busy: true,
  add: vi.fn(),
  row: {
    id: "r",
    day: "2026-11-16",
    title: "Train",
    place: null,
    alreadyOn: null,
    when: { first: "2026-11-16", last: "2026-11-16", startMinute: 540, endMinute: 615, allDay: false },
  },
  record: {
    id: "r",
    messageId: "m",
    mailboxId: "b",
    proposed: { end: null },
  },
}));

vi.mock("../../src/frame/commands.js", () => ({
  useFrame: () => ({
    host: {
      wires: { calendar: {} },
      features: { calendar: { places: { frommail: {} } } },
      engine: { store: { entries: () => [{ entity: data.record }] } },
    },
    commands: {},
  }),
}));
vi.mock("@ohmail/app-logic/reader", () => ({ isProtected: () => false }));
vi.mock("../../src/frommail/use-found.js", () => ({
  useFound: () => ({ rows: [data.row], today: data.row.day, target: { id: "work" } }),
  useAdd: () => ({ add: data.add, busy: data.busy }),
  useDismissFound: () => null,
}));
vi.mock("../../src/text/index.js", () => ({
  useLocale: () => "en",
  useText: () => (key: string) => key,
}));
vi.mock("../../src/invitations/index.js", () => ({ whenOf: () => "09:00" }));

const message = letter("m", { mailboxId: "b" });

function Rows() {
  return <>{useReceiptEventRows(message)}</>;
}

const shell = () => (
  <ReceiptEvents>
    <Rows />
  </ReceiptEvents>
);

afterEach(() => {
  cleanup();
  data.busy = true;
  vi.clearAllMocks();
});

it("while add is busy the add button says so and a press adds nothing", () => {
  data.busy = true;
  const { container } = render(shell());
  const button = within(container).getByRole("button", { name: "add" });
  button.focus();
  expect(document.activeElement).toBe(button);
  expect(button.getAttribute("aria-disabled")).toBe("true");
  fireEvent.click(button);
  expect(data.add).not.toHaveBeenCalled();
});

it("once add is free again the same button adds the row into the ticket's calendar", () => {
  data.busy = true;
  const { container, rerender } = render(shell());
  const busyButton = within(container).getByRole("button", { name: "add" });
  data.busy = false;
  rerender(shell());
  const button = within(container).getByRole("button", { name: "add" });
  expect(button).toBe(busyButton);
  button.focus();
  expect(document.activeElement).toBe(button);
  expect(button.hasAttribute("aria-disabled")).toBe(false);
  fireEvent.click(button);
  expect(data.add).toHaveBeenCalledTimes(1);
  expect(data.add).toHaveBeenCalledWith([data.row], "work");
});

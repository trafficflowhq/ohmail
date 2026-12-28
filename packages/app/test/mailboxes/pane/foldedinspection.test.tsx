/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MailboxRow, OrganizerPeek } from "@ohmail/app-logic/mailboxes/pane/types";
import { A, B, M, NOW, drawPane, fakePane, ok, row } from "./support.js";

/**
 * ONE CHECK AT A TIME, AS THE ROWS LIVE IT: a mailbox's check keeps the next row's check waiting while the read is
 * out and while what it found stands in the row that asked. When that row closes, what it found goes with it, and the
 * next row's check is free again.
 */
const settle = (): Promise<void> => act(async () => {});
const before = (minutes: number): string => new Date(NOW - minutes * 60_000).toISOString();

const reader = (): Partial<MailboxRow> => ({
  organizerRole: "reader",
  organizedBy: { kind: "local", name: "Studio laptop", since: before(6 * 24 * 60) },
  organizerState: "held",
  organizerReleasedAt: null,
});
const found = (active: boolean): OrganizerPeek => ({
  state: active ? "held" : "stopped",
  unreadable: 0,
  holders: [{ kind: "local", displayName: "Studio laptop", heartbeatAt: before(2 * 24 * 60), active }],
});

/** A row's body, found through its header button, whose name holds the mailbox's address. */
const rowOf = (part: string): HTMLElement => {
  const head = screen.getByRole("button", { name: new RegExp(part, "i") });
  const at = head.closest(".oh-accountrow");
  if (at === null) throw new Error(`no row for ${part}`);
  return at;
};
const pressIn = (part: string, label: string): HTMLButtonElement => {
  const match = [...rowOf(part).querySelectorAll("button")].find((b) => b.textContent === label);
  if (match === undefined) throw new Error(`no press named ${label} in ${part}'s row`);
  return match as HTMLButtonElement;
};
const openRow = (part: string): void => {
  fireEvent.click(screen.getByRole("button", { name: new RegExp(part, "i") }));
};

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval", "setTimeout", "clearTimeout"] });
  vi.setSystemTime(NOW);
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("the next check when the checked row closes", () => {
  it("frees the next row's check when the row that holds the found answer closes", async () => {
    const pane = fakePane({
      list: [ok([row("mbx-a", A, reader()), row("mbx-b", B, reader())])],
      allowance: [ok({ emailVerified: true, access: null })],
      organizer: [ok(found(true))],
    });
    drawPane(pane.wire, { opened: "mbx-a", service: "managed" });
    await settle();
    // Check the open row; its answer stands in it while the other row's check waits.
    fireEvent.click(pressIn("lichtgrat", M.organizerCheck as string));
    await settle();
    expect(
      pressIn("lichtgrat", M.organizerCancel as string),
      "the found answer stands with Cancel",
    ).toBeTruthy();
    openRow("berghof");
    await settle();
    const checks = [...rowOf("berghof").querySelectorAll("button")].filter(
      (b) => b.textContent === M.organizerCheck,
    );
    expect(checks).toHaveLength(1);
    expect((checks[0] as HTMLButtonElement).disabled, "the next check waits while the answer stands").toBe(
      true,
    );

    // Close the checked row: its answer leaves with it, and the next check is free.
    openRow("lichtgrat");
    await settle();
    expect(
      pressIn("berghof", M.organizerCheck as string).disabled,
      "a closed row's check frees the next",
    ).toBe(false);
    expect(pane.writes(), "no write was made").toEqual([]);
    expect(pane.of("organizer")).toHaveLength(1);
  });
});

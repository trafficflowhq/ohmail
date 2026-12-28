/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TICK_MS } from "@ohmail/app-logic/mailboxes/pane/rows";
import type { MailboxRow, OrganizerPeek } from "@ohmail/app-logic/mailboxes/pane/types";
import { A, B, M, NOW, drawPane, fakePane, ok, row } from "./support.js";

/**
 * A FINISHED CHECK WHOSE ROW A FRESH LIST NO LONGER HOLDS: the checked row stays remembered open, but a later refresh
 * lists only the other row. Its answer cannot stand in a row that no longer exists, so the next row's check is free
 * again. The check is never made to write.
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

describe("a check whose row a fresh list no longer holds", () => {
  it("frees the next row's check when a refresh stops listing the checked row", async () => {
    const pane = fakePane({
      list: [ok([row("mbx-a", A, reader()), row("mbx-b", B, reader())]), ok([row("mbx-b", B, reader())])],
      allowance: [ok({ emailVerified: true, access: null })],
      organizer: [ok(found(true))],
    });
    drawPane(pane.wire, { opened: "mbx-a", service: "managed" });
    await settle();
    fireEvent.click(pressIn("lichtgrat", M.organizerCheck as string));
    await settle();
    expect(
      pressIn("lichtgrat", M.organizerCancel as string),
      "the found answer stands with Cancel",
    ).toBeTruthy();
    openRow("berghof");
    await settle();
    expect(pressIn("berghof", M.organizerCheck as string).disabled, "the next check waits").toBe(true);

    // A refresh lists only the other row: the checked row is gone though still remembered open.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(TICK_MS);
    });
    expect(
      screen.queryByRole("button", { name: /lichtgrat/i }),
      "the fresh list dropped the first row",
    ).toBeNull();
    expect(
      pressIn("berghof", M.organizerCheck as string).disabled,
      "a vanished row's check frees the next",
    ).toBe(false);
    expect(pane.writes(), "no write was made").toEqual([]);
  });
});

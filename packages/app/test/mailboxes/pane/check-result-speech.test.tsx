/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Answered } from "@ohmail/app-logic/mailboxes/connect/types";
import { A, M, NOW, drawPane, fakePane, ok, row } from "./support.js";

/**
 * A SCREEN READER HEARS THE CHECK THROUGH: one live region stands for the whole check — while it runs, and the moment
 * it answers. The visible last-check line stays silent; the answer is spoken even when nothing visible replaces the
 * fresh-view sentence.
 */
const settle = (): Promise<void> => act(async () => {});
const ALLOWED = ok({ emailVerified: true, access: null });
const IN_STEP = ok({
  mailboxId: "mbx-a",
  folders: [{ folder: "INBOX", k: "in_step", server: 2, mirror: 2 }],
});

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval", "setTimeout", "clearTimeout"] });
  vi.setSystemTime(NOW);
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("the check result spoken in step", () => {
  it("one live region carries the check from press to answer, and a failed read is said too", async () => {
    let release: (answer: Answered<unknown>) => void = () => {};
    const held = new Promise<Answered<unknown>>((resolve) => {
      release = resolve;
    });
    const pane = fakePane({
      list: [ok([row("mbx-a", A)]), ok([row("mbx-a", A)])],
      allowance: [ALLOWED],
      selfCheck: [held, ok(null)],
    });
    drawPane(pane.wire, { opened: "mbx-a" });
    await settle();
    const status = screen.getByText(M.checkFreshView).closest('[role="status"]')!;

    fireEvent.click(screen.getByRole("button", { name: M.checkServer }));
    await settle();
    expect(status.isConnected).toBe(true);
    expect(status.getAttribute("aria-live")).not.toBe("off");
    expect(status.textContent?.trim()).toBe(M.checkBusy);

    await act(async () => {
      release(IN_STEP);
    });
    await settle();
    expect(status.isConnected).toBe(true);
    expect(status.textContent?.trim()).toBe(M.selfCheckInStep);
    expect(screen.getByText(M.checkInStep).textContent).toBe("In step");

    fireEvent.click(screen.getByRole("button", { name: M.checkServer }));
    await settle();
    expect(status.isConnected).toBe(true);
    expect(status.textContent?.trim()).toBe(M.selfCheckFailed);
    expect(status.textContent).not.toContain(M.selfCheckInStep);
  });
});

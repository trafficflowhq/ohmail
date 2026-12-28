/** @vitest-environment jsdom */
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { NONE } from "../../../src/mailboxes/pane/calls.js";
import type { MailboxRow } from "../../../src/mailboxes/pane/types.js";
import { useMailboxes } from "../../../src/mailboxes/pane/use-mailboxes.js";

const STAMP = "2026-12-01T00:00:00Z";
const LATER = "2026-12-02T00:00:00Z";

// A connected row carries an outage stamp, then the outage clears without the check moving,
// then the check moves later. The count comes only on a counted list.
function wire() {
  let outage = true;
  let later = false;
  const calls: boolean[] = [];
  const list = vi.fn((ask: { counts: boolean }) => {
    calls.push(ask.counts);
    const facts: Record<string, unknown> = {
      id: "oak",
      status: "connected",
      lastSyncAt: later ? LATER : STAMP,
      initialImportCompletedAt: STAMP,
      unreachableSince: outage ? STAMP : null,
    };
    if (ask.counts) facts.messageCount = later ? 42 : 12;
    return Promise.resolve({ ok: true, value: [facts as unknown as MailboxRow] });
  });
  return {
    calls,
    list,
    clearOutage: () => {
      outage = false;
    },
    moveCheck: () => {
      later = true;
    },
  };
}

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

it("a connected row whose outage clears still earns its count when the check moves", async () => {
  vi.useFakeTimers();
  const { calls, list, clearOutage, moveCheck } = wire();
  const { result, unmount } = renderHook(() =>
    useMailboxes({ wire: { list, allowance: NONE }, hidden: () => false }),
  );

  await act(async () => {});
  expect(result.current.rows?.[0]?.messageCount).toBe(12);

  // The outage clears, but the check has not moved: the old count stands, no fresh read.
  clearOutage();
  await act(async () => {
    await result.current.refresh();
  });
  expect(result.current.rows?.[0]?.messageCount).toBe(12);
  expect(calls).toEqual([true, false]);

  // The check moves now; the count read follows even though the outage stamp is already gone.
  moveCheck();
  await act(async () => {
    await result.current.refresh();
  });
  expect(result.current.rows?.[0]?.messageCount).toBe(42);
  expect(calls).toEqual([true, false, false, true]);

  // A further refresh at the same stamp reads no count.
  await act(async () => {
    await result.current.refresh();
  });
  expect(result.current.rows?.[0]?.messageCount).toBe(42);
  expect(calls).toEqual([true, false, false, true, false]);
  unmount();
});

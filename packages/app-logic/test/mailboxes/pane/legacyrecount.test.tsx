/** @vitest-environment jsdom */
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { NONE } from "../../../src/mailboxes/pane/calls.js";
import type { MailboxRow } from "../../../src/mailboxes/pane/types.js";
import { useMailboxes } from "../../../src/mailboxes/pane/use-mailboxes.js";

const STAMP = "2026-12-01T00:00:00Z";
const LATER = "2026-12-02T00:00:00Z";

// Phases: an error at the first stamp, then connected with a check that moved later. An older
// server omits both completion fields; with a null stamp the control keeps its old count.
// The count arrives only on counted requests.
function wire(nullStamp: boolean) {
  let phase = 0;
  const calls: boolean[] = [];
  const list = vi.fn((ask: { counts: boolean }) => {
    calls.push(ask.counts);
    const facts: Record<string, unknown> = {
      id: "oak",
      status: phase === 0 ? "error" : "connected",
      lastSyncAt: phase === 0 ? STAMP : LATER,
    };
    if (nullStamp) facts.initialImportCompletedAt = null;
    if (ask.counts && phase === 0) facts.messageCount = 12;
    if (ask.counts && phase === 1) facts.messageCount = 42;
    return Promise.resolve({ ok: true, value: [facts as unknown as MailboxRow] });
  });
  return {
    calls,
    list,
    advance: (next: number) => {
      phase = next;
    },
  };
}

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

it("a recovered mailbox on an older server earns its count from a newer check alone", async () => {
  vi.useFakeTimers();
  const { calls, list, advance } = wire(false);
  const { result, unmount } = renderHook(() =>
    useMailboxes({ wire: { list, allowance: NONE }, hidden: () => false }),
  );

  await act(async () => {});
  expect(result.current.rows?.[0]?.messageCount).toBe(12);

  // Connected again at a later check; the earned count read follows within the same refresh.
  advance(1);
  await act(async () => {
    await result.current.refresh();
  });
  expect(result.current.rows?.[0]?.messageCount).toBe(42);
  expect(calls).toEqual([true, false, true]);

  // A further refresh at the same stamp reads no count.
  await act(async () => {
    await result.current.refresh();
  });
  expect(result.current.rows?.[0]?.messageCount).toBe(42);
  expect(calls).toEqual([true, false, true, false]);
  unmount();
});

it("a mailbox whose completion stamp is explicitly null keeps its old count", async () => {
  vi.useFakeTimers();
  const { calls, list, advance } = wire(true);
  const { result, unmount } = renderHook(() =>
    useMailboxes({ wire: { list, allowance: NONE }, hidden: () => false }),
  );

  await act(async () => {});
  expect(result.current.rows?.[0]?.messageCount).toBe(12);

  advance(1);
  await act(async () => {
    await result.current.refresh();
  });
  expect(result.current.rows?.[0]?.messageCount).toBe(12);
  expect(calls).toEqual([true, false]);
  unmount();
});

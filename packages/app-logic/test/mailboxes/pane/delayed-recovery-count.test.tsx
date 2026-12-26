/** @vitest-environment jsdom */
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { NONE } from "../../../src/mailboxes/pane/calls.js";
import type { MailboxRow } from "../../../src/mailboxes/pane/types.js";
import { useMailboxes } from "../../../src/mailboxes/pane/use-mailboxes.js";

const STAMP = "2026-12-01T00:00:00Z";
const LATER = "2026-12-02T00:00:00Z";

// The row is driven by a phase: an error at the first stamp, then connected at that same stamp,
// then connected with a check that moved later. The count comes only on a counted list.
function wire() {
  let phase = 0;
  const calls: boolean[] = [];
  const list = vi.fn((ask: { counts: boolean }) => {
    calls.push(ask.counts);
    const facts: Record<string, unknown> = {
      id: "oak",
      status: phase === 0 ? "error" : "connected",
      lastSyncAt: phase === 2 ? LATER : STAMP,
      initialImportCompletedAt: STAMP,
    };
    if (ask.counts && phase === 0) facts.messageCount = 12;
    if (ask.counts && phase === 2) facts.messageCount = 42;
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

it("a recovery whose newer check arrives a poll late still earns its count", async () => {
  vi.useFakeTimers();
  const { calls, list, advance } = wire();
  const { result, unmount } = renderHook(() =>
    useMailboxes({ wire: { list, allowance: NONE }, hidden: () => false }),
  );

  await act(async () => {});
  expect(result.current.rows?.[0]?.messageCount).toBe(12);

  // Connected again, but the check has not moved: the old count stands, no fresh read.
  advance(1);
  await act(async () => {
    await result.current.refresh();
  });
  expect(result.current.rows?.[0]?.messageCount).toBe(12);
  expect(calls).toEqual([true, false]);

  // The check moves now; the count read follows even though the error row is already gone.
  advance(2);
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

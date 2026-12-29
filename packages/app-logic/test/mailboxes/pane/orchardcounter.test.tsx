/** @vitest-environment jsdom */
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { NONE } from "../../../src/mailboxes/pane/calls.js";
import { COUNT_TICKS, TICK_MS } from "../../../src/mailboxes/pane/rows.js";
import type { MailboxRow } from "../../../src/mailboxes/pane/types.js";
import { useMailboxes } from "../../../src/mailboxes/pane/use-mailboxes.js";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

/** One local connected row, both stamps null, no hosted fields; only counted answers carry a count. */
function wire(open: number) {
  let served = 0;
  const list = vi.fn(async ({ counts: asked }: { counts: boolean }) => {
    const count = asked ? (served + 1) * open : undefined;
    if (asked) served += 1;
    return {
      ok: true as const,
      value: [
        {
          id: "m",
          status: "connected",
          lastSyncAt: null,
          initialImportCompletedAt: null,
          ...(asked ? { messageCount: count } : {}),
        },
      ] as unknown as readonly MailboxRow[],
    };
  });
  return { list, served: () => served };
}

it("the count beside a mailbox already holding mail keeps moving before any stamp arrives", async () => {
  vi.useFakeTimers();
  const { list, served } = wire(12);
  const view = renderHook(() => useMailboxes({ wire: { list, allowance: NONE }, hidden: () => false }));
  await act(async () => {});
  const asks = () => list.mock.calls.map(([ask]) => (ask as { counts: boolean }).counts);
  for (let i = 0; i < 2 * COUNT_TICKS; i += 1) {
    await act(() => vi.advanceTimersByTimeAsync(TICK_MS));
  }
  expect(asks()).toEqual([true, false, false, true, false, false, true]);
  expect(view.result.current.rows?.[0]?.messageCount).toBe(36);
  expect(served()).toBe(3);
});

it("a mailbox whose opening count is zero is not counted again", async () => {
  vi.useFakeTimers();
  const { list } = wire(0);
  const view = renderHook(() => useMailboxes({ wire: { list, allowance: NONE }, hidden: () => false }));
  await act(async () => {});
  const asks = () => list.mock.calls.map(([ask]) => (ask as { counts: boolean }).counts);
  for (let i = 0; i < 2 * COUNT_TICKS; i += 1) {
    await act(() => vi.advanceTimersByTimeAsync(TICK_MS));
  }
  expect(asks()).toEqual([true, false, false, false, false, false, false]);
  expect(view.result.current.rows?.[0]?.messageCount).toBe(0);
});

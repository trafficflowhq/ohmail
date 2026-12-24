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

it("the open pane counts again while a mailbox is read for the first time, and once at rest", async () => {
  vi.useFakeTimers();
  const stamp = new Date(0).toISOString();
  let importedAt: string | null = null;
  const list = vi.fn(async (_ask: { counts: boolean }) => ({
    ok: true as const,
    value: [
      { id: "m1", status: "connected", lastSyncAt: stamp, initialImportCompletedAt: importedAt },
    ] as unknown as readonly MailboxRow[],
  }));
  renderHook(() => useMailboxes({ wire: { list, allowance: NONE }, hidden: () => false }));
  const counted = () => list.mock.calls.filter(([ask]) => ask.counts).length;
  const ticks = (n: number) => act(() => vi.advanceTimersByTimeAsync(n * TICK_MS));
  await ticks(0);
  expect(counted()).toBe(1);
  await ticks(2 * COUNT_TICKS);
  expect(counted()).toBe(3);
  importedAt = stamp;
  /* The end of the reading is counted once more, then nothing is. */
  await ticks(COUNT_TICKS);
  const settled = counted();
  await ticks(2 * COUNT_TICKS);
  expect(counted()).toBe(settled);
});

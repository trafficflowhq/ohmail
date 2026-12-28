/** @vitest-environment jsdom */
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Answered, MailboxId } from "../../../src/mailboxes/connect/types.js";
import type { FilingCalls } from "../../../src/mailboxes/pane/calls.js";
import type { MailboxRow } from "../../../src/mailboxes/pane/types.js";
import { useFilings } from "../../../src/mailboxes/pane/use-checks.js";

let read: ReturnType<typeof vi.fn>;
let calls: FilingCalls;

const group = (folder: string) => ({ mailboxId: "M", groups: [{ folder, count: 1, reasons: [] }] });

const rowOf = (oldestPendingAt: string, stuckSince: string, asOf: string): MailboxRow =>
  ({
    id: "M",
    provider: "imap",
    pendingMoves: 1,
    filing: {
      due: 1,
      deferred: 1,
      nextAttemptAt: null,
      attempts: 1,
      lastRefusalClass: null,
      stuck: 1,
      stuckSince,
      stuckRefusalClass: null,
      oldestPendingAt,
      asOf,
      lastCycleAt: null,
    },
  }) as unknown as MailboxRow;

beforeEach(() => {
  read = vi.fn((_id: MailboxId): Promise<Answered<unknown>> =>
    Promise.resolve({ ok: true, value: group("News") }),
  );
  calls = { read, retry: vi.fn(), leave: vi.fn() };
});

afterEach(cleanup);

it("a different letter taking the same spot re-reads the filings, a fresh asOf alone does not", async () => {
  const { result, rerender } = renderHook(({ row }) => useFilings(calls, row, () => {}), {
    initialProps: { row: rowOf("2026-12-25T10:00:00Z", "2026-12-25T10:00:00Z", "2026-12-25T10:00:00Z") },
  });
  await act(async () => {});
  expect(read).toHaveBeenCalledTimes(1);
  expect(result.current.read).toMatchObject({ k: "read", groups: [{ folder: "News", count: 1 }] });

  // Turnover: the oldest waiting letter moved out, ten minutes on.
  read.mockResolvedValue({ ok: true, value: group("Receipts") });
  rerender({ row: rowOf("2026-12-25T10:10:00Z", "2026-12-25T10:10:00Z", "2026-12-25T10:10:00Z") });
  await act(async () => {});
  expect(read).toHaveBeenCalledTimes(2);
  expect(result.current.read).toMatchObject({ k: "read", groups: [{ folder: "Receipts", count: 1 }] });

  // A fresh row with only the read time moved must not read a third time.
  rerender({ row: rowOf("2026-12-25T10:10:00Z", "2026-12-25T10:10:00Z", "2026-12-25T10:11:00Z") });
  await act(async () => {});
  expect(read).toHaveBeenCalledTimes(2);
  expect(result.current.read).toMatchObject({ k: "read", groups: [{ folder: "Receipts", count: 1 }] });
});

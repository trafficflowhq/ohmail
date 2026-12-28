/** @vitest-environment jsdom */
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { Answered, MailboxId } from "../../../src/mailboxes/connect/types.js";
import type { FilingCalls } from "../../../src/mailboxes/pane/calls.js";
import type { MailboxRow } from "../../../src/mailboxes/pane/types.js";
import { useFilings } from "../../../src/mailboxes/pane/use-checks.js";

const read = vi.fn((_id: MailboxId): Promise<Answered<unknown>> =>
  Promise.resolve({
    ok: true,
    value: { mailboxId: "M", groups: [{ folder: "News", count: 1, reasons: [] }] },
  }),
);
const calls: FilingCalls = { read, retry: vi.fn(), leave: vi.fn() };

const rowOf = (asOf: string): MailboxRow =>
  ({
    id: "M",
    provider: "imap",
    pendingMoves: 1,
    filing: {
      due: 1,
      deferred: 0,
      nextAttemptAt: null,
      attempts: 1,
      lastRefusalClass: null,
      stuck: 1,
      stuckSince: "2026-12-28T09:00:00Z",
      stuckRefusalClass: null,
      oldestPendingAt: "2026-12-28T09:00:00Z",
      asOf,
      lastCycleAt: null,
    },
  }) as unknown as MailboxRow;

afterEach(cleanup);

it("an unread filing read is retried by the next mailbox poll, and only then", async () => {
  read.mockResolvedValueOnce({ ok: false, refusal: { status: 503 } });
  const { result, rerender } = renderHook(({ row }) => useFilings(calls, row, () => {}), {
    initialProps: { row: rowOf("2026-12-28T09:00:00Z") },
  });
  await act(async () => {});
  expect(read).toHaveBeenCalledTimes(1);
  expect(result.current.read).toEqual({ k: "unread" });

  // A later poll of the same stuck row, the folder reader healthy again.
  rerender({ row: rowOf("2026-12-28T09:01:00Z") });
  await act(async () => {});
  expect(read).toHaveBeenCalledTimes(2);
  expect(result.current.read).toMatchObject({ k: "read", groups: [{ folder: "News", count: 1 }] });

  // A later poll after a good read does not read again.
  rerender({ row: rowOf("2026-12-28T09:02:00Z") });
  await act(async () => {});
  expect(read).toHaveBeenCalledTimes(2);
  expect(result.current.read).toMatchObject({ k: "read", groups: [{ folder: "News", count: 1 }] });
});

it("a lasting refusal is not asked again by every poll", async () => {
  read.mockClear();
  read.mockResolvedValue({ ok: false, refusal: { status: 403 } });
  const { rerender } = renderHook(({ row }) => useFilings(calls, row, () => {}), {
    initialProps: { row: rowOf("2026-12-28T09:00:00Z") },
  });
  await act(async () => {});
  for (const minute of ["01", "02", "03"]) {
    rerender({ row: rowOf(`2026-12-28T09:${minute}:00Z`) });
    await act(async () => {});
  }
  expect(read).toHaveBeenCalledTimes(1);
});

/** @vitest-environment jsdom */
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Answered, MailboxId } from "../../../src/mailboxes/connect/types.js";
import type { FilingCalls } from "../../../src/mailboxes/pane/calls.js";
import type { MailboxRow } from "../../../src/mailboxes/pane/types.js";
import { useFilings } from "../../../src/mailboxes/pane/use-checks.js";

let nextAttemptAt: string;
let read: ReturnType<typeof vi.fn>;
let calls: FilingCalls;

beforeEach(() => {
  nextAttemptAt = "2026-12-26T09:00:00Z";
  read = vi.fn((_id: MailboxId) =>
    Promise.resolve({
      ok: true,
      value: {
        mailboxId: "M",
        groups: [{ folder: "F", count: 1, reasons: [], nextAttemptAt }],
      },
    } satisfies Answered<unknown>),
  );
  calls = { read, retry: vi.fn(), leave: vi.fn() };
});

afterEach(cleanup);

const rowOf = (asOf: string): MailboxRow =>
  ({
    id: "M",
    provider: "imap",
    pendingMoves: 1,
    filing: { stuck: 1, deferred: 1, due: 0, nextAttemptAt, asOf },
  }) as unknown as MailboxRow;

it("a poll that moves only the read stamp keeps the filings and their next attempt as they were", async () => {
  const { result, rerender } = renderHook(({ row }) => useFilings(calls, row, () => {}), {
    initialProps: { row: rowOf("when one") },
  });
  await act(async () => {});
  expect(read).toHaveBeenCalledTimes(1);

  rerender({ row: rowOf("when two") });
  await act(async () => {});
  expect(read).toHaveBeenCalledTimes(1);
  expect(result.current.read).toMatchObject({
    k: "read",
    groups: [{ nextAttemptAt: "2026-12-26T09:00:00Z" }],
  });
});

it("a server that postpones the next attempt makes the filings read again at the new time", async () => {
  const { result, rerender } = renderHook(({ row }) => useFilings(calls, row, () => {}), {
    initialProps: { row: rowOf("when one") },
  });
  await act(async () => {});
  expect(read).toHaveBeenCalledTimes(1);

  nextAttemptAt = "2026-12-26T10:00:00Z";
  rerender({ row: rowOf("when two") });
  await act(async () => {});
  expect(read).toHaveBeenCalledTimes(2);
  expect(result.current.read).toMatchObject({
    k: "read",
    groups: [{ nextAttemptAt: "2026-12-26T10:00:00Z" }],
  });
});

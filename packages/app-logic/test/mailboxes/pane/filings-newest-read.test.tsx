/** @vitest-environment jsdom */
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Answered, MailboxId } from "../../../src/mailboxes/connect/types.js";
import type { FilingCalls } from "../../../src/mailboxes/pane/calls.js";
import type { MailboxRow } from "../../../src/mailboxes/pane/types.js";
import { useFilings } from "../../../src/mailboxes/pane/use-checks.js";

let pending: Array<(answer: Answered<unknown>) => void>;
let read: ReturnType<typeof vi.fn>;
let calls: FilingCalls;

beforeEach(() => {
  pending = [];
  read = vi.fn(
    (_id: MailboxId) =>
      new Promise<Answered<unknown>>((resolve) => {
        pending.push(resolve);
      }),
  );
  calls = { read, retry: vi.fn(), leave: vi.fn() };
});

afterEach(cleanup);

const rowOf = (stuck: number): MailboxRow =>
  ({ id: "M", provider: "imap", filing: { stuck } }) as unknown as MailboxRow;

const group = (count: number) => ({ mailboxId: "M", groups: [{ folder: "F", count, reasons: [] }] });

it("a newer filings read keeps its count when the older read finishes after it", async () => {
  const { result, rerender } = renderHook(({ row }) => useFilings(calls, row, () => {}), {
    initialProps: { row: rowOf(2) },
  });
  expect(read).toHaveBeenCalledTimes(1);
  rerender({ row: rowOf(1) });
  expect(read).toHaveBeenCalledTimes(2);

  await act(async () => {
    pending[1]({ ok: true, value: group(1) });
  });
  expect(result.current.read).toMatchObject({ k: "read", groups: [{ folder: "F", count: 1 }] });

  await act(async () => {
    pending[0]({ ok: true, value: group(2) });
  });
  expect(result.current.read).toMatchObject({ k: "read", groups: [{ folder: "F", count: 1 }] });
});

it("an unreadable newest read stays unread when a valid older read finishes after it", async () => {
  const { result, rerender } = renderHook(({ row }) => useFilings(calls, row, () => {}), {
    initialProps: { row: rowOf(2) },
  });
  rerender({ row: rowOf(1) });
  expect(read).toHaveBeenCalledTimes(2);

  await act(async () => {
    pending[1]({ ok: true, value: null });
  });
  expect(result.current.read).toEqual({ k: "unread" });

  await act(async () => {
    pending[0]({ ok: true, value: group(2) });
  });
  expect(result.current.read).toEqual({ k: "unread" });
  expect(read).toHaveBeenCalledTimes(2);
});

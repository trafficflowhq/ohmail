/** @vitest-environment jsdom */
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { NONE } from "../../../src/mailboxes/pane/calls.js";
import type { MailboxesInput } from "../../../src/mailboxes/pane/use-mailboxes.js";
import { useMailboxes } from "../../../src/mailboxes/pane/use-mailboxes.js";

type Answer = Awaited<ReturnType<MailboxesInput["wire"]["list"]>>;

const OPENED: Answer = { ok: true, value: [] };
const REFUSED = {
  ok: false,
  refusal: { status: 503, code: null, message: "slow", details: {} },
} as unknown as Answer;

afterEach(() => {
  cleanup();
});

it("a second write settling after a failed refresh unveils the roster", async () => {
  const list = vi.fn<MailboxesInput["wire"]["list"]>();
  list.mockResolvedValueOnce(OPENED);
  list.mockResolvedValueOnce(REFUSED);
  list.mockResolvedValue(OPENED);
  const { result } = renderHook(() => useMailboxes({ wire: { list, allowance: NONE }, hidden: () => false }));

  await act(async () => {});

  // The first write cannot settle: its read is refused, so the rows stay withheld.
  let settled: boolean | undefined;
  await act(async () => {
    settled = await result.current.afterWrite();
  });
  expect(settled).toBe(false);
  expect(result.current.behind).toBe(true);
  expect(result.current.refused).not.toBeNull();

  // The second write's read answers: the rows come back and the refusal clears.
  await act(async () => {
    settled = await result.current.afterWrite();
  });
  expect(settled).toBe(true);
  expect(result.current.behind).toBe(false);
  expect(result.current.refused).toBeNull();

  // A plain refresh over the settled rows changes nothing.
  await act(async () => {
    await result.current.refresh();
  });
  expect(result.current.behind).toBe(false);
});

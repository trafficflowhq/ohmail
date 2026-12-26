/** @vitest-environment jsdom */
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { junkKey, useJunkView, type JunkKeyed } from "../../src/screener/junk-view.js";
import type { ScreenerKeyWords } from "../../src/screener/keys.js";

afterEach(cleanup);

const words: ScreenerKeyWords = {
  next: "next",
  prev: "previous",
  accept: "accept",
  applyAll: "apply all",
  card: "card",
  segPrev: "section before",
  segNext: "section after",
  undo: "undo",
  close: "close",
  file: {
    ohbox: "file ohbox",
    reads: "file reads",
    receipts: "file receipts",
    screened: "file screened",
    spam: "file spam",
  },
  fileRead: {
    ohbox: "file as read ohbox",
    reads: "file as read reads",
    receipts: "file as read receipts",
    screened: "file as read screened",
    spam: "file as read spam",
  },
};

const first: JunkKeyed = { mailboxId: "a", uidValidity: "1", uid: 1 };
const second: JunkKeyed = { mailboxId: "a", uidValidity: "1", uid: 2 };

function renderView(rows: readonly JunkKeyed[], selected: string | null) {
  const select = vi.fn();
  const openBody = vi.fn();
  const hook = renderHook(
    ({ rows: list, selected: picked }) =>
      useJunkView({
        active: true,
        rows: list,
        selected: picked,
        select,
        openBody,
        words,
        go: () => undefined,
        undo: () => undefined,
        oneColumn: true,
      }),
    { initialProps: { rows, selected } },
  );
  return { hook, select, openBody };
}

it("a new letter after the list emptied stays behind the list until its own press", () => {
  const firstKey = junkKey(first);
  const secondKey = junkKey(second);
  const { hook, openBody } = renderView([first], firstKey);
  act(() => hook.result.current.select(firstKey));
  expect(hook.result.current.full).toBe(true);
  expect(openBody).toHaveBeenCalledTimes(1);
  hook.rerender({ rows: [], selected: null });
  expect(hook.result.current.openKey).toBe(null);
  hook.rerender({ rows: [second], selected: null });
  expect(hook.result.current.openKey).toBe(secondKey);
  expect(hook.result.current.full).toBe(false);
  expect(openBody).toHaveBeenCalledTimes(1);
  expect(openBody).toHaveBeenCalledWith(first);
  act(() => hook.result.current.select(secondKey));
  expect(hook.result.current.full).toBe(true);
  expect(openBody).toHaveBeenCalledTimes(2);
  expect(openBody).toHaveBeenLastCalledWith(second);
});

it("a continuous nonempty refresh keeps the letter covering and asks nothing more", () => {
  const key = junkKey(first);
  const { hook, openBody } = renderView([first], key);
  act(() => hook.result.current.select(key));
  expect(hook.result.current.full).toBe(true);
  expect(openBody).toHaveBeenCalledTimes(1);
  hook.rerender({ rows: [{ ...first }], selected: key });
  expect(hook.result.current.full).toBe(true);
  expect(hook.result.current.openKey).toBe(key);
  expect(openBody).toHaveBeenCalledTimes(1);
});

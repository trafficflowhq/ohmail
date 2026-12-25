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

const row: JunkKeyed = { mailboxId: "a", uidValidity: "1", uid: 1 };

function renderView(oneColumn: boolean, selected: string | null, list: readonly JunkKeyed[]) {
  const select = vi.fn();
  const openBody = vi.fn();
  const hook = renderHook(
    ({ active, rows }) =>
      useJunkView({
        active,
        rows,
        selected,
        select,
        openBody,
        words,
        go: () => undefined,
        undo: () => undefined,
        oneColumn,
      }),
    { initialProps: { active: true, rows: list } },
  );
  return { hook, select, openBody };
}

it("leaving the section drops the open letter and asks its text again on the return", () => {
  const key = junkKey(row);
  const { hook, openBody } = renderView(true, key, [row]);
  /* On arrival the chosen row stands open but the letter does not cover, so nothing is asked. */
  expect(hook.result.current.openKey).toBe(key);
  expect(hook.result.current.full).toBe(false);
  expect(openBody).not.toHaveBeenCalled();
  expect(hook.result.current.keys.length).toBeGreaterThan(0);
  /* Picking the open row puts the letter over the list and asks its text once. */
  act(() => hook.result.current.select(key));
  expect(hook.result.current.full).toBe(true);
  expect(openBody).toHaveBeenCalledTimes(1);
  /* Another section takes the screen; the letter goes back behind the list. */
  hook.rerender({ active: false, rows: [row] });
  expect(hook.result.current.full).toBe(false);
  /* Back on the section: the same row stands open, closed, and nothing new is asked. */
  hook.rerender({ active: true, rows: [row] });
  expect(hook.result.current.full).toBe(false);
  expect(hook.result.current.openKey).toBe(key);
  expect(openBody).toHaveBeenCalledTimes(1);
  /* The second press opens the letter again and asks its text a second time. */
  act(() => hook.result.current.select(key));
  expect(hook.result.current.full).toBe(true);
  expect(openBody).toHaveBeenCalledTimes(2);
});

it("a fresh copy of the same rows keeps the letter open and asks nothing more", () => {
  const key = junkKey(row);
  const { hook, openBody } = renderView(true, key, [row]);
  act(() => hook.result.current.select(key));
  expect(hook.result.current.full).toBe(true);
  expect(openBody).toHaveBeenCalledTimes(1);
  hook.rerender({ active: true, rows: [{ ...row }] });
  expect(hook.result.current.full).toBe(true);
  expect(hook.result.current.openKey).toBe(key);
  expect(openBody).toHaveBeenCalledTimes(1);
});

it("two columns read the open row as soon as the section is on screen", () => {
  const { hook, openBody } = renderView(false, null, [row]);
  expect(openBody).toHaveBeenCalledTimes(1);
  expect(openBody).toHaveBeenCalledWith(row);
  expect(hook.result.current.full).toBe(false);
});

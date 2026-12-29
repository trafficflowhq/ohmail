/** @vitest-environment jsdom */
import { act, cleanup, renderHook } from "@testing-library/react";
import { useState } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { junkKey, useJunkView, type JunkKeyed } from "../../src/screener/junk-view.js";
import type { ScreenerKeyWords } from "../../src/screener/keys.js";

afterEach(() => {
  cleanup();
  openBody.mockClear();
});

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

const rowOne: JunkKeyed = { mailboxId: "a", uidValidity: "1", uid: 1 };
const rowTwo: JunkKeyed = { mailboxId: "a", uidValidity: "1", uid: 2 };
const keyOne = junkKey(rowOne);
const keyTwo = junkKey(rowTwo);

const openBody = vi.fn();
const go = (): void => undefined;
const undo = (): void => undefined;

function Harness({ rows }: { rows: readonly JunkKeyed[] }) {
  const [selected, select] = useState<string | null>(null);
  return useJunkView({
    active: true,
    rows,
    selected,
    select,
    openBody,
    words,
    go,
    undo,
    oneColumn: true,
  });
}

const renderView = (rows: readonly JunkKeyed[]) =>
  renderHook(({ list }) => Harness({ rows: list }), { initialProps: { list: rows } });

const asked = (): string[] => openBody.mock.calls.map(([item]) => junkKey(item));

it("the open letter falls back to the list when its row leaves the list", () => {
  const hook = renderView([rowOne, rowTwo]);
  act(() => hook.result.current.select(keyTwo));
  expect(hook.result.current.full).toBe(true);
  /* A rescue takes the open row off the list: the first row must not inherit the covering letter. */
  hook.rerender({ list: [rowOne] });
  expect(hook.result.current.openKey).toBe(keyOne);
  expect(hook.result.current.full).toBe(false);
  expect(asked()).toEqual([keyTwo]);
  /* Choosing the first row deliberately opens its letter and asks its text. */
  act(() => hook.result.current.select(keyOne));
  expect(hook.result.current.full).toBe(true);
  expect(asked()).toEqual([keyTwo, keyOne]);
});

it("a deliberate step keeps an open reader open, and a same-rows refresh asks nothing more", () => {
  const hook = renderView([rowOne, rowTwo]);
  act(() => hook.result.current.select(keyTwo));
  const up = hook.result.current.step.up;
  expect(up).not.toBeNull();
  act(() => up!());
  expect(hook.result.current.openKey).toBe(keyOne);
  expect(hook.result.current.full).toBe(true);
  expect(asked()).toEqual([keyTwo, keyOne]);
  hook.rerender({ list: [{ ...rowOne }, { ...rowTwo }] });
  expect(hook.result.current.full).toBe(true);
  expect(asked()).toHaveLength(2);
});

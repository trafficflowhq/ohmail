/** @vitest-environment jsdom */
import type { ScreenerSenderDTO } from "@ohmail/wire";
import { act, renderHook } from "@testing-library/react";
import { createElement, type PropsWithChildren } from "react";
import { ConsentContext, useConsentState } from "@ohmail/app-logic/consent";
import { describe, expect, it } from "vitest";
import { useScreenerView, type ScreenerKeyWords, type ScreenerState } from "@ohmail/app-logic/screener";
import { viewRowId } from "../../src/screener/view.js";

/* A pressed filter whose group emptied stays cleared: a new sender there shows the whole queue again. */
const sender = (id: string, over: Partial<ScreenerSenderDTO> = {}): ScreenerSenderDTO =>
  ({
    id,
    segment: "waiting",
    from: { name: id.toUpperCase(), address: `${id}@${id}.example` },
    initial: id[0]!.toUpperCase(),
    time: "2026-11-10T09:00:00.000Z",
    scope: "sender",
    derived: true,
    ai: null,
    held: [],
    ...over,
  }) as unknown as ScreenerSenderDTO;
const suggesting = (id: string, dest: string) => sender(id, { ai: { dest, reason: "r" } as never });
const WORDS: ScreenerKeyWords = {
  next: "next",
  prev: "prev",
  accept: "accept",
  applyAll: "apply all",
  card: "card",
  segPrev: "section before",
  segNext: "section after",
  undo: "undo",
  close: "close",
  file: { ohbox: "file o", reads: "file r", receipts: "file c", screened: "file n", spam: "file x" },
  fileRead: { ohbox: "read o", reads: "read r", receipts: "read c", screened: "read n", spam: "read x" },
};
function ConsentFixture({ children }: PropsWithChildren) {
  const row = useConsentState(false, null, "none");
  return createElement(ConsentContext.Provider, { value: row }, children);
}
function state(waiting: ScreenerSenderDTO[]): ScreenerState {
  return {
    waiting,
    screenedOut: [],
    spam: [],
    decided: [],
    role: { mode: "organizer", name: null, reason: null, oauthOnly: false },
    isExiting: () => false,
    decide: () => {},
    markAllSpam: () => {},
    applyAll: () => {},
    queueSettled: true,
  } as unknown as ScreenerState;
}
function view(waiting: ScreenerSenderDTO[]) {
  return renderHook(
    (props: { state: ScreenerState }) =>
      useScreenerView({
        state: props.state,
        segment: "waiting",
        selected: null,
        select: () => {},
        go: () => {},
        undo: () => false,
        words: WORDS,
        oneColumn: false,
        reader: { open: false, setOpen: () => {} },
      }),
    { initialProps: { state: state(waiting) }, wrapper: ConsentFixture },
  );
}
describe("the released pile stays released", () => {
  it("a new sender in the emptied group does not bring the pressed filter back", () => {
    const reads = suggesting("a", "reads");
    const spam = suggesting("b", "spam");
    const receipts = suggesting("d", "receipts");
    const fresh = suggesting("c", "reads");
    const hook = view([reads, spam, receipts]);
    act(() => hook.result.current.filter.choose("reads"));
    hook.rerender({ state: state([spam, receipts]) });
    expect(hook.result.current.filter.active).toBeNull();
    hook.rerender({ state: state([fresh, spam, receipts]) });
    expect(hook.result.current.filter.active).toBeNull();
    expect(hook.result.current.rows.map(viewRowId)).toEqual(["c", "b", "d"]);
  });
  it("the pressed filter can be chosen again and shows only its group", () => {
    const reads = suggesting("c", "reads");
    const spam = suggesting("b", "spam");
    const receipts = suggesting("d", "receipts");
    const late = suggesting("a", "reads");
    const hook = view([reads, spam, receipts]);
    act(() => hook.result.current.filter.choose("reads"));
    hook.rerender({ state: state([reads, spam, receipts, late]) });
    expect(hook.result.current.filter.active).toBe("reads");
    expect(hook.result.current.rows.map(viewRowId)).toEqual(["c", "a"]);
  });
});

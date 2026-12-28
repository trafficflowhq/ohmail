/** @vitest-environment jsdom */
/**
 * HISTORY'S BLANK ANSWERS FOR THE WHOLE LIST OR NOT AT ALL: while the window shows only part of the
 * letters, counting unread among the loaded rows reports the window, not the account.
 */
import { cleanup, render } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { HistoryModel } from "@ohmail/app-logic/history";
import { HistoryAbove } from "../../src/history/HistoryAbove.js";

/** The blank each render of the meeting handed over, newest last. */
const blanks = vi.hoisted(() => ({ held: [] as Array<{ label: string; hot: boolean } | null> }));

vi.mock("../../src/place-list/index.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/place-list/index.js")>();
  return {
    ...actual,
    PlaceMeeting: (props: { blank: { label: string; hot: boolean } | null }): ReactNode => {
      blanks.held.push(props.blank);
      return null;
    },
  };
});

vi.mock("../../src/text/index.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/text/index.js")>();
  return {
    ...actual,
    useText: () => (key: string, opts?: { count?: number }) =>
      opts && opts.count !== undefined ? `${key} ${opts.count}` : key,
  };
});

function letter(id: string, unread: boolean): { id: string; unread: boolean } {
  return { id, unread };
}

function modelWith(rows: { id: string; unread: boolean }[], total: number): HistoryModel {
  return {
    list: { rows, visit: null },
    months: [],
    count: total,
    loading: false,
    empty: false,
    placeOf: () => "Ohbox",
    stamp: (iso: string) => iso,
    store: { down: false, retry: () => {} },
    windowed: { scroller: { current: null }, window: {}, total, slots: rows, jump: () => {} },
  } as unknown as HistoryModel;
}

beforeEach(() => {
  blanks.held.length = 0;
});
afterEach(() => cleanup());

describe("the blank above History's columns", () => {
  it("a partial window says nothing, however many unread it holds", () => {
    const firstTwo = [letter("first", true), letter("second", false)];
    const restTwo = [letter("third", true), letter("fourth", true)];
    const view = render(<HistoryAbove model={modelWith(firstTwo, 4)}>{null}</HistoryAbove>);
    expect(blanks.held[blanks.held.length - 1]).toEqual({ label: "blank.none", hot: false });
    view.rerender(<HistoryAbove model={modelWith(restTwo, 4)}>{null}</HistoryAbove>);
    expect(blanks.held[blanks.held.length - 1]).toEqual({ label: "blank.none", hot: false });
  });

  it("a whole list counts its unread", () => {
    const all = [
      letter("first", true),
      letter("second", false),
      letter("third", true),
      letter("fourth", true),
    ];
    render(<HistoryAbove model={modelWith(all, 4)}>{null}</HistoryAbove>);
    expect(blanks.held[blanks.held.length - 1]).toEqual({ label: "blank.unread 3", hot: true });
  });
});

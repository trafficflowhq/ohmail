/** @vitest-environment jsdom */
/** A Ctrl wheel zooms in the browser, not a reading hand: the pending month landing must survive it. */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ComponentProps, ReactNode } from "react";
import { HistoryList } from "../../src/history/HistoryList.js";

const h = vi.hoisted(() => ({
  box: null as HTMLDivElement | null,
  months: [] as { month: string | null; start: number; count: number }[],
  select: vi.fn(),
  scrollTo: vi.fn(),
  jump: vi.fn(),
}));
vi.mock("@ohmail/app-logic/history", () => ({
  useHistoryModel: () => ({
    windowed: {
      slots: [],
      scroller: { current: h.box },
      window: { scrollTo: h.scrollTo, start: 0, padTop: 0, padBottom: 0, rowHeight: 20 },
      jump: h.jump,
      total: 6,
    },
    list: { rows: [], verbs: [], cursor: null, press: null, walk: { select: h.select } },
    months: h.months,
    loading: false,
    empty: false,
    placeOf: () => "",
    stamp: (iso: string) => iso,
    store: { down: false, retry: () => undefined },
  }),
}));
vi.mock("../../src/place-list/index.js", () => ({
  ListColumn: ({ children }: { children?: ReactNode }) => children ?? null,
  ListMenu: () => null,
  LetterRows: () => null,
}));
vi.mock("../../src/place-list/QuickFind.js", () => ({ useListFind: () => ({}) }));
vi.mock("../../src/place-list/use-row-contact.js", () => ({ useRowContact: () => ({}) }));
vi.mock("../../src/place-list/use-row-selection.js", () => ({ useMailRowSelection: () => ({}) }));
vi.mock("../../src/place-list/mark-all-read.js", () => ({ unreadIdsOf: () => [] }));
vi.mock("../../src/place-list/MailSelectionFoot.js", () => ({ MailSelectionFoot: () => null }));
vi.mock("../../src/ohbox/squares-run.js", () => ({
  useSquaresRoom: () => null,
  SquaresRoomContext: { Provider: ({ children }: { children?: ReactNode }) => children ?? null },
}));
vi.mock("../../src/text/index.js", () => ({ useText: () => (key: string) => key, useLocale: () => "en" }));
vi.mock("@ohmail/ui/mail", () => ({
  ListHead: () => null,
  MonthRail: ({ onPick }: { onPick: (id: string, keyboard: boolean) => void }) => (
    <button onClick={() => onPick("m:2026-11", false)}>rail</button>
  ),
}));

const plan = { device: "desktop", pointer: "fine" } as unknown as ComponentProps<typeof HistoryList>["plan"];
beforeEach(() => {
  h.box = document.createElement("div");
  h.months = [{ month: "2026-11", start: 0, count: 6 }];
  h.select.mockClear();
  h.scrollTo.mockClear();
  h.jump.mockClear();
});
afterEach(cleanup);

it.each([
  { ctrl: true, lands: true },
  { ctrl: false, lands: false },
])("wheel with ctrl $ctrl: the pending landing survives when $lands", ({ ctrl, lands }) => {
  const view = render(<HistoryList plan={plan} />);
  fireEvent.click(screen.getByRole("button"));
  h.scrollTo.mockClear();
  fireEvent.wheel(h.box!, { deltaY: 90, ctrlKey: ctrl });
  view.rerender(<HistoryList plan={plan} />);
  if (lands) {
    expect(h.scrollTo).toHaveBeenCalledWith(0);
  } else {
    expect(h.scrollTo).not.toHaveBeenCalled();
  }
});

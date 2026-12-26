/** @vitest-environment jsdom */
/** One month alone still releases its pin on a wheel: the top row may sit outside the window. */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi, type ComponentProps } from "vitest";
import type { ReactNode } from "react";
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

it("a wheel away from the single month does not ask for its start again", () => {
  const view = render(<HistoryList plan={plan} />);
  fireEvent.click(screen.getByRole("button"));
  expect(h.jump).toHaveBeenCalledWith(0);
  expect(h.scrollTo).toHaveBeenCalledWith(0);
  h.scrollTo.mockClear();
  fireEvent.wheel(h.box!);
  view.rerender(<HistoryList plan={plan} />);
  expect(h.scrollTo).not.toHaveBeenCalled();
});

it("still lands on the month while no row shows it", () => {
  const view = render(<HistoryList plan={plan} />);
  fireEvent.click(screen.getByRole("button"));
  h.scrollTo.mockClear();
  view.rerender(<HistoryList plan={plan} />);
  expect(h.scrollTo).toHaveBeenCalledWith(0);
});

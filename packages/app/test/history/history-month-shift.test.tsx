/** @vitest-environment jsdom */
/** The pressed month lands on its current start, not the slot it had, when new mail shifts the rows. */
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
    <button onClick={() => onPick("m:2026-11", true)}>rail</button>
  ),
}));
const plan = { device: "desktop", pointer: "fine" } as unknown as ComponentProps<typeof HistoryList>["plan"];
function renderList() {
  h.box = document.createElement("div");
  h.months = [
    { month: "2026-12", start: 0, count: 2 },
    { month: "2026-11", start: 2, count: 4 },
  ];
  return render(<HistoryList plan={plan} />);
}
function addRow(index: string, id: string): void {
  const row = document.createElement("div");
  row.className = "oh-row";
  row.dataset.index = index;
  row.dataset.id = id;
  h.box!.append(row);
}
beforeEach(() => {
  h.select.mockClear();
  h.scrollTo.mockClear();
  h.jump.mockClear();
});
afterEach(cleanup);

it("lands on the requested month's new start when new mail shifts the first rows", () => {
  const view = renderList();
  fireEvent.click(screen.getByRole("button"));
  expect(h.jump).toHaveBeenCalledWith(2);
  expect(h.scrollTo).toHaveBeenCalledWith(2);
  h.months = [
    { month: "2026-12", start: 0, count: 3 },
    { month: "2026-11", start: 3, count: 4 },
  ];
  addRow("2", "Dec2");
  addRow("3", "Nov3");
  view.rerender(<HistoryList plan={plan} />);
  expect(h.select).toHaveBeenCalledTimes(1);
  expect(h.select).toHaveBeenCalledWith("Nov3");
});

it("still lands on the same row when the months are unchanged", () => {
  const view = renderList();
  fireEvent.click(screen.getByRole("button"));
  addRow("2", "Nov2");
  view.rerender(<HistoryList plan={plan} />);
  expect(h.select).toHaveBeenCalledTimes(1);
  expect(h.select).toHaveBeenCalledWith("Nov2");
});

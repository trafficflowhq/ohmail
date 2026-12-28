/** @vitest-environment jsdom */
/** The rail's landing works in CSS pixels however the text size scales the row's rect. */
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

/** Stamp the text size and stub the boxes: the box top at 50, the row's top 80 CSS pixels past it. */
function stamp(zoom: number): void {
  document.documentElement.style.setProperty("--ui-zoom", String(zoom));
  h.box!.getBoundingClientRect = () => new DOMRect(0, 50, 200, 400);
  h.box!.querySelector(".oh-row")!.getBoundingClientRect = () => new DOMRect(0, 50 + 80 * zoom, 200, 80);
}
beforeEach(() => {
  h.box = document.createElement("div");
  h.box.scrollTop = 200;
  const row = document.createElement("div");
  row.className = "oh-row";
  row.dataset.index = "3";
  row.dataset.id = "nov";
  h.box.append(row);
  h.months = [
    { month: "2026-12", start: 0, count: 3 },
    { month: "2026-11", start: 3, count: 3 },
  ];
  h.select.mockClear();
  h.scrollTo.mockClear();
  h.jump.mockClear();
});
afterEach(() => {
  document.documentElement.style.removeProperty("--ui-zoom");
  cleanup();
});

it.each([
  ["at the enlarged text size", 1.25],
  ["at the reduced text size", 0.9],
])("one press lands on November's first letter %s", (label: string, zoom: number) => {
  stamp(zoom);
  render(<HistoryList plan={plan} />);
  fireEvent.click(screen.getByRole("button"));
  expect(h.jump).toHaveBeenCalledWith(3);
  expect(h.box!.scrollTop).toBe(280);
});

it("one press at the usual size still lands at scrollTop 280", () => {
  stamp(1);
  render(<HistoryList plan={plan} />);
  fireEvent.click(screen.getByRole("button"));
  expect(h.jump).toHaveBeenCalledWith(3);
  expect(h.box!.scrollTop).toBe(280);
});

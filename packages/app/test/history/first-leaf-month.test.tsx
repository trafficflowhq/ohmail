/** @vitest-environment jsdom */
/** The list opens at its newest month while no row is measured yet, not at the undated tail's place. */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi, type ComponentProps } from "vitest";
import type { ReactNode } from "react";
import { HistoryList } from "../../src/history/HistoryList.js";
const h = vi.hoisted(() => ({
  box: null as HTMLDivElement | null,
  months: [] as { month: string | null; start: number; count: number }[],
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
      total: 3,
    },
    list: { rows: [], verbs: [], cursor: null, press: null, walk: { select: vi.fn() } },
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
  MonthRail: ({
    current,
    entries,
    onPick,
  }: {
    current?: string;
    entries: { id: string }[];
    onPick: (id: string, keyboard: boolean) => void;
  }) => (
    <button onClick={() => onPick("m:none", false)}>
      {`${current ?? "none"} ${entries.map((entry) => entry.id).join(",")}`}
    </button>
  ),
}));
const plan = { device: "desktop", pointer: "fine" } as unknown as ComponentProps<typeof HistoryList>["plan"];
function renderList() {
  h.box = document.createElement("div");
  h.months = [
    { month: "2026-12", start: 0, count: 2 },
    { month: null, start: 2, count: 1 },
  ];
  return render(<HistoryList plan={plan} />);
}
beforeEach(() => {
  h.scrollTo.mockClear();
  h.jump.mockClear();
});
afterEach(cleanup);

it("opens at the newest month, not the undated tail, while no row is measured", () => {
  renderList();
  expect(screen.getByRole("button").textContent).toBe("m:2026-12 y:2026,m:2026-12,m:none");
});

it("keeps the pressed undated month current after a rerender", () => {
  const view = renderList();
  fireEvent.click(screen.getByRole("button"));
  expect(h.jump).toHaveBeenCalledWith(2);
  view.rerender(<HistoryList plan={plan} />);
  expect(screen.getByRole("button").textContent).toBe("m:none y:2026,m:none");
});

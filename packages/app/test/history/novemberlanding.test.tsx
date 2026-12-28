/** @vitest-environment jsdom */
/** Zoom and modifier keys during a keyboard jump to November leave the pin standing: the row still lands. */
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
      total: 60,
    },
    count: 60,
    list: { rows: [], verbs: [], cursor: null, press: null, walk: { select: h.select } },
    months: h.months,
    loading: false,
    empty: false,
    placeOf: () => "",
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
type Pane = ComponentProps<typeof HistoryList>;
const props: Pane = {
  plan: { device: "desktop", pointer: "fine" } as unknown as Pane["plan"],
  route: { place: "history", sub: null, open: null, stage: null, words: {} } as unknown as Pane["route"],
  keysHere: true,
};
beforeEach(() => {
  h.box = document.createElement("div");
  document.body.appendChild(h.box);
  h.months = [
    { month: "2026-12", start: 0, count: 50 },
    { month: "2026-11", start: 50, count: 10 },
  ];
  h.select.mockClear();
  h.scrollTo.mockClear();
  h.jump.mockClear();
});
afterEach(() => {
  cleanup();
  h.box?.remove();
});
const cases: { label: string; init: KeyboardEventInit; keeps: boolean }[] = [
  { label: "Shift", init: { key: "Shift", shiftKey: true }, keeps: true },
  { label: "Ctrl+plus", init: { key: "+", ctrlKey: true }, keeps: true },
  { label: "ArrowDown", init: { key: "ArrowDown" }, keeps: false },
];
it.each(cases)("$label during a keyboard jump", ({ init, keeps }) => {
  const view = render(<HistoryList {...props} />);
  fireEvent.click(screen.getByRole("button"));
  fireEvent.keyDown(document, init);
  h.box!.innerHTML =
    '<div class="oh-row" data-index="50" data-id="nov"><button class="oh-row-open"></button></div>';
  const open = h.box!.querySelector(".oh-row-open")!;
  view.rerender(<HistoryList {...props} />);
  if (keeps) {
    expect(h.select).toHaveBeenCalledTimes(1);
    expect(h.select).toHaveBeenCalledWith("nov");
    expect(document.activeElement).toBe(open);
  } else {
    expect(h.select).not.toHaveBeenCalled();
    expect(document.activeElement).not.toBe(open);
  }
});

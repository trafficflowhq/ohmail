/** @vitest-environment jsdom */
/** A keyboard pick of the month already on show still lands on its first letter: the pick must commit. */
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
  MonthRail: ({ onPick }: { onPick?: (id: string, keyboard: boolean) => void }) => (
    <button onClick={(event) => onPick?.("m:2026-12", event.detail === 0)}>rail</button>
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
  /* The list already stands on its first month and every rect is zero, so there is no drift to correct. */
  h.box.innerHTML =
    '<div class="oh-row" data-index="0" data-id="dec"><button class="oh-row-open"></button></div>';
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
const rail = (): HTMLElement => screen.getByRole("button", { name: "rail" });
it("a pointer pick of the month on show leaves the letter alone", () => {
  render(<HistoryList {...props} />);
  rail().focus();
  fireEvent.click(rail(), { detail: 1 });
  expect(h.select).not.toHaveBeenCalled();
  expect(document.activeElement).toBe(rail());
});
it("a keyboard pick of the month on show lands on its first letter", () => {
  const view = render(<HistoryList {...props} />);
  // That first press only commits the month: the next one has to land although nothing else moved.
  fireEvent.click(rail(), { detail: 1 });
  rail().focus();
  fireEvent.click(rail(), { detail: 0 });
  const open = h.box!.querySelector<HTMLElement>(".oh-row-open")!;
  expect(h.select).toHaveBeenCalledTimes(1);
  expect(h.select).toHaveBeenCalledWith("dec");
  expect(document.activeElement).toBe(open);
  view.rerender(<HistoryList {...props} />);
  expect(h.select).toHaveBeenCalledTimes(1);
  expect(document.activeElement).toBe(open);
});

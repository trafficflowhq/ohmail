/** @vitest-environment jsdom */
/**
 * RECEIPTS DRAWN IN PART, above and below its line: one of the rows that are drawn takes Tab, and an arrow pressed on a
 * row's small button goes on from that row, however far away the open one is.
 */
import { act, cleanup, fireEvent, waitFor } from "@testing-library/react";
import type { CursorStaging } from "@ohmail/app-logic/ohbox";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import * as stagingHooks from "../../src/ohbox/staging.js";
import { mountStreamFrame, receipt } from "./registered-world.js";

const part = vi.hoisted(() => ({ start: 0, end: 9 }));
vi.mock("../../src/stream/RowsWindow.js", async (original) => ({
  ...(await original<object>()),
  useRowsWindow: () => ({ ...part, padTop: 0, padBottom: 0, scrollTo: () => undefined }),
}));

beforeEach(() => {
  Element.prototype.scrollIntoView ??= () => undefined;
  Element.prototype.scrollTo ??= () => undefined;
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

/* Newest first: r7 to r4 above the line, r3 to r0 below it. The line has slot 4. */
const LETTERS = Array.from({ length: 8 }, (_, i) => receipt(`r${i}`, 10 + i, { unread: i > 3 }));
const LINE = { "view_meta:receipts_waterline": { newestSeenId: "r3", at: LETTERS[3]!.date } };

function draw(start: number, end: number, open = "") {
  Object.assign(part, { start, end });
  const { page, address } = mountStreamFrame({ at: `#/receipts${open}`, letters: LETTERS, rows: LINE });
  const rows = () => [...page.container.querySelectorAll<HTMLElement>(".oh-row[data-id]")];
  const stops = () =>
    rows()
      .filter((row) => row.querySelector<HTMLElement>(".oh-row-open")!.tabIndex === 0)
      .map((row) => row.dataset.id);
  return { address, rows, stops };
}

it.each([
  [2, 4, ["r5", "r4"]],
  [2, 7, ["r5", "r4", "r3", "r2"]],
  [5, 9, ["r3", "r2", "r1", "r0"]],
] as const)("slots %i to %i: the first drawn row takes Tab", async (start, end, drawn) => {
  const { rows, stops } = draw(start, end, "/m/r7");
  await waitFor(() => expect(rows().map((row) => row.dataset.id)).toEqual(drawn));
  expect(stops()).toEqual([drawn[0]]);
});

it("an arrow on a row's small button goes to the row beside it", async () => {
  const { address, rows } = draw(5, 9, "/m/r7");
  await waitFor(() => expect(rows()).toHaveLength(4));
  const slot = rows()[1]!.closest<HTMLElement>(".oh-row-slot")!;
  const small = [...slot.querySelectorAll<HTMLElement>("button")].find((b) => !b.closest(".oh-row"))!;
  small.focus();
  fireEvent.keyDown(small, { key: "ArrowDown" });
  fireEvent.keyUp(small, { key: "ArrowDown" });
  await waitFor(() => expect(address.read()).toContain("/m/r1"));
});

it("a held arrow far from the open letter leaves one stop, the row it came to", async () => {
  const waiting: Array<() => void> = [];
  const later = (run: () => void) => {
    waiting.push(run);
    return () => void waiting.splice(waiting.indexOf(run) >>> 0, 1);
  };
  const staging: CursorStaging = { afterPaint: later, after: (_ms, run) => later(run), now: (run) => run() };
  vi.spyOn(stagingHooks, "useCursorStaging").mockReturnValue(staging);
  const { rows, stops } = draw(5, 9, "/m/r7");
  await waitFor(() => expect(rows()).toHaveLength(4));
  expect(stops()).toEqual(["r3"]);
  const first = rows()[0]!.querySelector<HTMLElement>(".oh-row-open")!;
  act(() => first.focus());
  fireEvent.keyDown(first, { key: "ArrowDown", repeat: true });
  fireEvent.keyDown(first, { key: "ArrowDown", repeat: true });
  expect(waiting.length, "the letter waits for the key to rest").toBeGreaterThan(0);
  expect(stops()).toEqual(["r1"]);
});

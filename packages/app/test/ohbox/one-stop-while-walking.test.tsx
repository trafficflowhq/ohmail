/** @vitest-environment jsdom */
/** While an arrow is held the row it came to stands ahead of the open letter: that row alone takes Tab. */
import { act, cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { CursorStaging } from "@ohmail/app-logic/ohbox";
import type { EngineMessage } from "@ohmail/wire";
import { Frame } from "../../src/frame/Frame.js";
import * as stagingHooks from "../../src/ohbox/staging.js";
import { TextProvider } from "../../src/text/index.js";
import { FOLDERS_ON, LIST_WORDS, listFrame } from "../places/list-seat.js";
import { letter } from "../reader/support/mail.js";

const SENDER = { name: "Cedar studio", address: "cedar@kiln.example" };
const ADMITTED = {
  id: "cedar",
  kind: "sender",
  match: SENDER.address,
  destination: "INBOX",
  priority: 0,
  provenance: "manual",
  enabled: true,
  stats: { hits: 0, lastHitAt: null, demotions: 0 },
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
};
const at = (id: string, day: number): EngineMessage => {
  const date = new Date(Date.UTC(2026, 10, day, 9)).toISOString();
  return letter(id, { subject: `Glaze ${id}`, date, arrivedAt: date, from: SENDER });
};

beforeEach(() => {
  localStorage.clear();
  Element.prototype.animate ??= () => ({ cancel() {}, finished: Promise.resolve() }) as unknown as Animation;
  Element.prototype.scrollIntoView ??= () => undefined;
  Element.prototype.scrollTo ??= () => undefined;
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

/** Four letters, newest first, over a page whose frames are painted by hand. */
async function standList() {
  const waiting: Array<() => void> = [];
  const later = (run: () => void) => {
    waiting.push(run);
    return () => void waiting.splice(waiting.indexOf(run) >>> 0, 1);
  };
  const staging: CursorStaging = { afterPaint: later, after: (_ms, run) => later(run), now: (run) => run() };
  vi.spyOn(stagingHooks, "useCursorStaging").mockReturnValue(staging);
  const paint = () => {
    for (const run of waiting.splice(0)) run();
  };
  const { host } = listFrame({
    letters: [at("a", 10), at("b", 11), at("c", 12), at("d", 13)],
    more: { "rule:cedar": ADMITTED },
    first: "#/ohbox",
    consent: FOLDERS_ON,
  });
  const { container } = render(
    <TextProvider locale="en" messages={LIST_WORDS} timeZone="Europe/Zurich">
      <Frame host={host} />
    </TextProvider>,
  );
  const rows = () => [...container.querySelectorAll<HTMLElement>(".oh-row-open")];
  const which = (of: (row: HTMLElement) => boolean) => rows().flatMap((row, i) => (of(row) ? [i] : []));
  await waitFor(() => expect(rows()).toHaveLength(4));
  return {
    rows,
    paint,
    waiting,
    stops: () => which((row) => row.tabIndex === 0),
    open: () => which((row) => row.closest(".oh-row")!.hasAttribute("data-open")),
  };
}

it("the row the arrows came to is the one stop, before its letter opens and after", async () => {
  const { rows, stops, paint, waiting } = await standList();
  act(() => rows()[0]!.focus());
  fireEvent.click(rows()[0]!);
  act(paint);
  expect(stops()).toEqual([0]);
  fireEvent.keyDown(rows()[0]!, { key: "ArrowDown", repeat: true });
  expect(waiting.length, "the letter waits for the row's frame").toBeGreaterThan(0);
  expect(stops()).toEqual([1]);
  fireEvent.keyDown(document.activeElement!, { key: "ArrowDown", repeat: true });
  expect(stops()).toEqual([2]);
  fireEvent.keyUp(document.activeElement!, { key: "ArrowDown" });
  act(paint);
  expect(stops()).toEqual([2]);
});

it("is the one stop too where no letter was open yet", async () => {
  const { rows, stops } = await standList();
  expect(stops()).toEqual([0]);
  fireEvent.keyDown(document.body, { key: "j", repeat: true });
  fireEvent.keyDown(document.body, { key: "j", repeat: true });
  expect(stops()).toEqual([1]);
  fireEvent.keyDown(document.body, { key: "j", repeat: true });
  expect(stops()).toEqual([2]);
  expect(rows()).toHaveLength(4);
});

it("with nothing open, a step from the first row opens it, and from another row goes on", async () => {
  const { rows, open, paint } = await standList();
  act(() => rows()[0]!.focus());
  fireEvent.keyDown(rows()[0]!, { key: "j" });
  act(paint);
  expect(open()).toEqual([0]);
  cleanup();
  const again = await standList();
  act(() => again.rows()[2]!.focus());
  fireEvent.keyDown(again.rows()[2]!, { key: "j" });
  act(again.paint);
  expect(again.open()).toEqual([3]);
});

it.each([
  ["down from a row", 0, 2, "row", "ArrowDown", 3],
  ["down from a row's small button", 0, 1, "button", "ArrowDown", 2],
  ["up from a row", 1, 3, "row", "ArrowUp", 2],
] as const)(
  "walks %s that has the keyboard, not from the open letter",
  async (_what, opened, from, on, key, to) => {
    const { rows, open, paint } = await standList();
    fireEvent.click(rows()[opened]!);
    act(paint);
    expect(open()).toEqual([opened]);
    const row = rows()[from]!;
    const slot = row.closest<HTMLElement>(".oh-row-slot")!;
    const small = [...slot.querySelectorAll<HTMLElement>("button")].find((b) => !b.closest(".oh-row"));
    const start = on === "row" ? row : small!;
    act(() => start.focus());
    fireEvent.keyDown(start, { key });
    fireEvent.keyUp(start, { key });
    act(paint);
    expect(open()).toEqual([to]);
    expect(document.activeElement).toBe(rows()[to]);
  },
);

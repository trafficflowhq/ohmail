/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { screenerKeys, type ScreenerKeyWords } from "@ohmail/app-logic/screener";
import { modelOf, mountPlace, sender, type Asked } from "../../../packages/app/test/screener/screener-world.js";

afterEach(cleanup);

const advice = (dest: "reads" | "ohbox") => ({ ai: { dest, confidence: 0.9, rationale: "Suggestion" } });
const queue = [
  sender("ada", "Ada", advice("reads")),
  sender("ben", "Ben"),
  sender("cleo", "Cleo", advice("reads")),
  sender("dan", "Dan", advice("ohbox")),
  sender("eve", "Eve"),
];

function mount() {
  const asked: Asked = { flushes: 0, decided: [] };
  mountPlace(modelOf(asked, {
    waiting: queue, waitingCount: 5, suggestedCount: 3, suggestedDests: ["ohbox", "reads"],
  }));
  return asked.decided;
}

const selected = () => within(screen.getByRole("region", { name: "Reading" })).getByRole("heading", { name: /goes to|Where should/ });
function key(name: string) {
  act(() => { fireEvent.keyDown(document.body, { key: name }); });
}

const destinationWords = { ohbox: "Ohbox", reads: "News", receipts: "Receipts", screened: "Screen out", spam: "Spam" };
const words: ScreenerKeyWords = {
  next: "Next", prev: "Previous", accept: "Accept", applyAll: "Apply",
  card: "Sender card", segPrev: "Previous section", segNext: "Next section", undo: "Undo",
  close: "Close", file: destinationWords, fileRead: destinationWords,
};

const idle = () => {};
const bindings = (suggested: "reads" | null) => screenerKeys({
  words, segment: "waiting", step: { down: idle, up: idle }, decidable: true,
  decide: idle, suggested, applyAll: idle, card: idle, go: idle, undo: idle, escape: null,
});

describe("the old Screener and the new screen", () => {
  it("open the same sender after a decision: the one below, never the top", () => {
    const decided = mount();
    key("j");
    key("j");
    expect(selected().textContent).toMatch(/^Cleo goes to/);
    key("n");
    expect(decided).toEqual([{ id: "cleo", dest: "screened", read: false, scope: "sender" }]);
    expect(selected().textContent).toMatch(/^Dan goes to/);
  });

  it("bind the same Screener keys, with Shift only on the three that let a sender in", () => {
    const chords = bindings(null).filter((binding) => binding.group === "screener").map((binding) => binding.chord);
    expect([...new Set(chords)].sort()).toEqual(
      ["Escape", "Enter", "shift+a", "s", "[", "]", "o", "s r", "s c", "n", "s x", "shift+o", "shift+r", "shift+c", "z"].sort(),
    );
  });

  it("group the queue the same way, with the same counts", () => {
    mount();
    fireEvent.click(screen.getByRole("button", { name: "All 5" }));
    const filter = within(screen.getByRole("menu", { name: "Show only senders suggested for one place" }));
    expect(filter.getAllByRole("menuitemradio")).toEqual(
      ["All 5", "Ohbox 1", "News 2", "No suggestion 2"].map((name) => filter.getByRole("menuitemradio", { name })),
    );
  });

  it("let Enter file a sender with a real suggestion where it says, and nothing else", () => {
    const decided = mount();
    key("j");
    expect(selected().textContent).toMatch(/^Where should Ben go/);
    expect(bindings(null).find((binding) => binding.chord === "Enter")?.disabled).toBe(true);
    key("Enter");
    expect(decided).toEqual([]);
    key("j");
    expect(selected().textContent).toMatch(/^Cleo goes to News/);
    expect(bindings("reads").find((binding) => binding.chord === "Enter")?.disabled).toBe(false);
    key("Enter");
    expect(decided).toEqual([{ id: "cleo", dest: "reads", read: false, scope: "sender" }]);
  });

  it("Shift and Down ticks the next sender, Shift and Up takes it back", () => {
    mount();
    const ticked = () =>
      [...document.querySelectorAll<HTMLElement>(".oh-row[data-picked]")].map((row) => row.dataset.id);
    const arrow = (name: string): void => {
      act(() => { fireEvent.keyDown(document.body, { key: name, shiftKey: true }); });
    };
    expect(ticked()).toEqual([]);
    // The walk down with Shift ticked the pair the gesture spans — the open row and the one
    // it lands on — exactly as the Ohbox's extend chords do, on the very same pick set.
    arrow("ArrowDown");
    expect(selected().textContent, "the cursor did not walk down").toMatch(/^Where should Ben go/);
    expect(ticked()).toEqual(["ada", "ben"]);
    // Shift-up walks the cursor back and ADDS the row it lands on: the Ohbox's range never
    // removes what it walks back over, and this is that range, not a second way to keep picks.
    arrow("ArrowUp");
    expect(selected().textContent, "the cursor did not come back").toMatch(/^Ada goes to/);
    expect(ticked(), "the ticks did not survive the way back").toEqual(["ada", "ben"]);
  });
});

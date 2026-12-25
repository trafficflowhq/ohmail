/**
 * A reader stays on a held letter while older cards and pictures arrive above it. The anchor puts
 * the newest letter under the pad; after a hand scroll the anchor is gone, a prepend moves the
 * column by exactly what it inserted, and a card growing wholly above the port moves the column by
 * exactly that growth while a card straddling the port does not. A seeded story walks it step by
 * step; every failure names its seed and step.
 */
import { describe, expect, it } from "vitest";
import {
  heldAnchorTop,
  heldAnchored,
  heldHoldShift,
  heldKeepTop,
  heldWantsMore,
  HELD_ANCHOR_PAD_PX,
} from "../../src/lists/held-window.js";

/** The port is 400 tall; its top is 0 in the viewport coordinates these functions use. */
const PORT = 400;
/** The three original cards, each 300 tall; the newest one's top in content is 600. */
const CARD = 300;
/** Where the reader's hand scroll leaves the column. */
const HAND_SCROLL = 280;
/** The older cards that arrive on a prepend, each 200 tall. */
const OLD_CARD = 200;
/** Steps of the seeded story. */
const STEPS = 32;
/** How many cards can grow in one step. */
const CARDS = 6;

/** One mounted card: a stable identity and a height that growth changes. */
interface Card {
  readonly id: string;
  height: number;
}

/** Each card's top in content: the heights of the cards above it. */
const contentTops = (cards: readonly Card[]): number[] => {
  const tops: number[] = [];
  let next = 0;
  for (const card of cards) {
    tops.push(next);
    next += card.height;
  }
  return tops;
};

/** The draw the task fixes: advance the state, then take an index among n choices. */
const pick = (state: { s: number }, n: number): number => {
  state.s = (Math.imul(state.s, 1664525) + 1013904223) >>> 0;
  return Math.floor((state.s / 4294967296) * n);
};

const fail = (seed: number, step: number, message: string): never => {
  throw new Error(`seed ${seed}, step ${step}: ${message}`);
};

describe("staying on a held letter as older cards and pictures arrive", () => {
  it("anchors at the pad, stops being anchored after a hand scroll, asks for more, and keeps the reader's place after a prepend", () => {
    // Three cards of 300 in order; the newest is the last, its top at 600.
    const cards: Card[] = [
      { id: "first-original", height: CARD },
      { id: "second", height: CARD },
      { id: "newest", height: CARD },
    ];

    // The anchor puts the newest letter at its top, under the pad of 14: 600 - 14 = 586.
    const anchoredAt = heldAnchorTop(0, CARD * 2, 0);
    expect(anchoredAt).toBe(586);
    expect(anchoredAt).toBe(CARD * 2 - HELD_ANCHOR_PAD_PX);
    expect(heldAnchored(anchoredAt, anchoredAt)).toBe(true);

    // A hand scroll to 280: not where the column was last put, so the anchor no longer holds, and
    // the top of the mounted slice sits 280 above the port — the column asks for more letters.
    expect(heldAnchored(anchoredAt, HAND_SCROLL)).toBe(false);
    const sliceTop = contentTops(cards)[0] - HAND_SCROLL;
    expect(sliceTop).toBe(-280);
    expect(heldWantsMore({ sliceTop, port: PORT, scrollTop: HAND_SCROLL, scrolled: true })).toBe(true);

    // Three older cards of 200 arrive above at unchanged scroll. KEEP moves the column by exactly
    // the 600 inserted: the first original card keeps its offset of -280 into the viewport.
    const firstOriginalTopBefore = contentTops(cards)[0] - HAND_SCROLL;
    expect(firstOriginalTopBefore).toBe(-280);
    const keptTop = heldKeepTop(HAND_SCROLL, firstOriginalTopBefore, firstOriginalTopBefore + 3 * OLD_CARD);
    expect(keptTop).toBe(880);
    const grown: Card[] = [
      { id: "older-third", height: OLD_CARD },
      { id: "older-second", height: OLD_CARD },
      { id: "older-first", height: OLD_CARD },
      ...cards,
    ];
    const firstOriginalTopAfter = contentTops(grown)[3] - keptTop;
    expect(firstOriginalTopAfter).toBe(-280);
  });

  it("tracks the letter by identity through growth: only a change wholly above the port shifts, pictures grow by random amounts", () => {
    // Seed fifteen and seed forty-one, thirty-two steps each. The column: three older cards of
    // 200 prepended above the letter and its two siblings of 300, after the hand scroll to 280
    // and the prepend kept the column at 880.
    for (const seed of [15, 41]) {
      const state = { s: seed };
      const cards: Card[] = [
        { id: "older-first", height: OLD_CARD },
        { id: "older-second", height: OLD_CARD },
        { id: "older-third", height: OLD_CARD },
        { id: "letter", height: CARD },
        { id: "next", height: CARD },
        { id: "newest", height: CARD },
      ];
      let scrollTop = heldKeepTop(HAND_SCROLL, -HAND_SCROLL, -HAND_SCROLL + 3 * OLD_CARD);
      expect(scrollTop).toBe(880);
      const letterIndex = cards.findIndex((card) => card.id === "letter");
      expect(letterIndex).toBe(3);

      for (let step = 0; step < STEPS; step += 1) {
        // Two distinct cards grow. Step one is pinned: the first prepended card and the first
        // original card, 20 each. Later steps draw two distinct indices and a size from 1 to 30.
        let grew: [number, number];
        let deltas: [number, number];
        if (step === 0) {
          grew = [0, 3];
          deltas = [20, 20];
        } else {
          const first = pick(state, CARDS);
          const rest = pick(state, CARDS - 1);
          const second = rest >= first ? rest + 1 : rest;
          grew = [first, second];
          deltas = [pick(state, 30) + 1, pick(state, 30) + 1];
        }

        // Feed the shift the new viewport bottoms at the pre-adjustment scroll: each card's
        // bottom after its own growth and every growth above it, less the scroll now. Fed in
        // reverse card order, so the lower card of the pair is fed first.
        const pair = grew.map((index, i) => ({ index, delta: deltas[i] })).sort((a, b) => a.index - b.index);
        const tops = contentTops(cards);
        let aboveGrowth = 0;
        const changes: { bottom: number; delta: number }[] = [];
        for (const card of pair) {
          const bottom = tops[card.index] + cards[card.index].height + card.delta + aboveGrowth - scrollTop;
          aboveGrowth += card.delta;
          changes.push({ bottom, delta: card.delta });
        }
        changes.reverse();

        const shift = heldHoldShift(0, changes);

        // The pinned step grew 40 in total, but only the prepended card lies wholly above the
        // port; the letter straddles it, so only 20 may shift the column.
        if (step === 0 && shift !== 20) fail(seed, step, `shift ${shift}, expected 20`);

        // Apply the shift by keeping the reader's offset, then grow.
        scrollTop = heldKeepTop(scrollTop, 0, shift);
        for (let i = 0; i < 2; i += 1) {
          cards[grew[i]].height += deltas[i];
        }

        // Independent expectation: the column offset equals the new sum of heights before the
        // first original card plus the reader's offset of 280 into it — and the letter, found by
        // identity, still sits at exactly that offset above the port top.
        const sumBeforeFirstOriginal = cards[0].height + cards[1].height + cards[2].height;
        const expected = sumBeforeFirstOriginal + HAND_SCROLL;
        if (scrollTop !== expected) fail(seed, step, `offset ${scrollTop}, expected ${expected}`);
        const letterTop = contentTops(cards)[letterIndex] - scrollTop;
        if (letterTop !== -HAND_SCROLL) fail(seed, step, `letter top ${letterTop}, expected -280`);
      }
    }
  });
});

/** @vitest-environment jsdom */
import { describe, expect, it } from "vitest";
import { foldSanitized, type MetAt } from "../src/quoted-fold";

/**
 * ONE STORY, READ MANY WAYS: a Gmail reply whose new words stay and whose quoted history folds
 * away, with four resource locations carried across the reads. Each read cuts a fresh document and
 * asks the fold what is still in it: a resource met only in the history drops, one met in the new
 * words stays, one met in both stays, and one recorded nowhere stays.
 */

const LEAD = "Thanks, Monday works for us. I will bring the guest list tomorrow.";
const OLD = "Here is the plan for the workshop on Monday. We start at nine and finish at four.";
const BASE =
  `<div>${LEAD}</div>` +
  `<div class="gmail_quote">` +
  `<div dir="ltr" class="gmail_attr">On Thu, Nov 12, 2026 at 09:05, Team &lt;team@example.invalid&gt; wrote:<br></div>` +
  `<br>` +
  `<blockquote class="gmail_quote"><div>${OLD}</div></blockquote>` +
  `</div>`;

const CIDS = ["guest-one@example.invalid", "guest-two@example.invalid"];
const LINKS = ["https://example.invalid/agenda-one", "https://example.invalid/agenda-two"];
const ASKS = ["https://example.invalid/rsvp-one", "https://example.invalid/rsvp-two"];
const BLOCKED = [
  { url: "https://example.invalid/track-one", via: "img" },
  { url: "https://example.invalid/track-two", via: "img" },
];

/** Where each of the four resource kinds was met: the lead div, the old div, both, or nowhere. */
const PLACES = ["lead", "old", "both", "unrecorded"] as const;
type Place = (typeof PLACES)[number];

function draw(state: { s: number }, n: number): number {
  state.s = (Math.imul(state.s, 1664525) + 1013904223) >>> 0;
  return Math.floor((state.s / 4294967296) * n);
}

function entriesFor(keys: readonly string[], els: readonly Element[] | null): Map<string, readonly Element[]> {
  const m = new Map<string, readonly Element[]>();
  if (els !== null) for (const k of keys) m.set(k, els);
  return m;
}

function readOnce(seed: number, step: number, places: readonly Place[]): void {
  const root = document.createElement("div");
  root.innerHTML = BASE;
  const leadDiv = root.firstElementChild as Element;
  const oldDiv = root.querySelector("blockquote.gmail_quote > div") as Element;
  const at = (p: Place): readonly Element[] | null => (p === "lead" ? [leadDiv] : p === "old" ? [oldDiv] : p === "both" ? [leadDiv, oldDiv] : null);
  const met: MetAt = {
    blocked: entriesFor(BLOCKED.map((b) => `${b.via}:${b.url}`), at(places[0])),
    cids: entriesFor(CIDS, at(places[1])),
    links: entriesFor(LINKS, at(places[2])),
    asks: entriesFor(ASKS, at(places[3])),
  };
  const { historyAt, fold } = foldSanitized(root, { prose: false, blocked: BLOCKED, cids: CIDS, links: LINKS, asks: ASKS, met, walk: () => null });
  const where = `seed ${seed}, step ${step}, places ${places.join(",")}`;
  expect(fold, where).not.toBeNull();
  if (fold === null) throw new Error(`no fold at ${where}`);
  expect(historyAt, where).toBe("trailing");
  expect(fold.at, where).toBe("trailing");
  expect(fold.html, where).toContain(LEAD);
  expect(fold.html, where).not.toContain("workshop");
  const kept = <T,>(all: readonly T[], place: Place): T[] => (place === "old" ? [] : [...all]);
  expect(fold.blocked, where).toEqual(kept(BLOCKED, places[0]));
  expect(fold.cids, where).toEqual(kept(CIDS, places[1]));
  expect(fold.links, where).toEqual(kept(LINKS, places[2]));
  expect(fold.asks, where).toEqual(kept(ASKS, places[3]));

  const pristine = document.createElement("div");
  pristine.innerHTML = BASE;
  expect(pristine.textContent, where).toContain(LEAD);
  expect(pristine.textContent, where).toContain(OLD);
  expect(BLOCKED, where).toEqual([{ url: "https://example.invalid/track-one", via: "img" }, { url: "https://example.invalid/track-two", via: "img" }]);
  expect(CIDS, where).toEqual(["guest-one@example.invalid", "guest-two@example.invalid"]);
  expect(LINKS, where).toEqual(["https://example.invalid/agenda-one", "https://example.invalid/agenda-two"]);
  expect(ASKS, where).toEqual(["https://example.invalid/rsvp-one", "https://example.invalid/rsvp-two"]);
}

describe("the folded document keeps only the resources its new words carry", () => {
  it("moves one location at random through thirty-two reads at seed fifteen", () => {
    const state = { s: 15 };
    const places: Place[] = ["lead", "old", "both", "unrecorded"];
    for (let step = 0; step < 32; step += 1) {
      readOnce(15, step, places);
      places[draw(state, PLACES.length)] = PLACES[draw(state, PLACES.length)];
    }
  });

  it("moves one location at random through thirty-two reads at seed forty-one", () => {
    const state = { s: 41 };
    const places: Place[] = ["lead", "old", "both", "unrecorded"];
    for (let step = 0; step < 32; step += 1) {
      readOnce(41, step, places);
      places[draw(state, PLACES.length)] = PLACES[draw(state, PLACES.length)];
    }
  });
});
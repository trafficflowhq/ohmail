/**
 * Switching the catalogue under an open reader: the saved place table and the saved ago copy must
 * answer the newly handed words on every access — German when a full German register is there, the
 * English fallback when it is absent or answers empty — while the locale and zone track the
 * register, and a custom folder keeps its leaf in every state.
 */
import { describe, expect, it } from "vitest";
import {
  activeFormatLocale,
  activeFormatZone,
  setFormatWords,
  type FormatWords,
} from "../../src/text/format-words.js";
import { agoStamp, AGO_COPY, placeLabel, PLACE_LABEL } from "../../src/text/format.js";
import type { Translator } from "../../src/text/translator.js";

const DE_PLACE: Record<string, string> = { receipts: "Belege", screened: "Aussortiert" };

/** One noon and a reader ten seconds later — young enough for the just-now arm of agoStamp. */
const NOON_ISO = "2026-03-05T12:00:00.000Z";
const NOW = new Date("2026-03-05T12:00:10.000Z").getTime();

function register(
  locale: "de" | "en",
  zone: string,
  place: Translator | null,
  relativeTime: Translator | null,
): FormatWords {
  return {
    locale: () => locale,
    zone: () => zone,
    translatorOf: (namespace) =>
      namespace === "place" ? place : namespace === "relativeTime" ? relativeTime : null,
  };
}

const dePlace: Translator = (key) => DE_PLACE[key] ?? "";
const deAgo: Translator = () => "gerade eben";
const emptyAnswer: Translator = () => "";

/** The five registers a step may draw: none, full German, German without place, English, German answering empty. */
const STATES: (FormatWords | null)[] = [
  null,
  register("de", "UTC", dePlace, deAgo),
  register("de", "UTC", null, deAgo),
  register("en", "Europe/Zurich", null, null),
  register("de", "UTC", emptyAnswer, emptyAnswer),
];

/** The plan's walk: advance the seed then draw, same arithmetic on every call. */
function drawFactory(seed: number): (n: number) => number {
  let s = seed >>> 0;
  return (n: number): number => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return Math.floor((s / 4294967296) * n);
  };
}

/** The saved references: the live tables the rows read, held once for the whole walk. */
const placeTable = PLACE_LABEL;
const agoTable = AGO_COPY;

function walk(seed: number): void {
  const draw = drawFactory(seed);
  try {
    for (let step = 0; step < 32; step++) {
      const stateIndex = draw(5);
      const custom = draw(2) === 0 ? "Work/Plan" : "Archive/Plan";
      setFormatWords(STATES[stateIndex]);
      const at = `seed ${seed} step ${step}`;
      const fullGerman = stateIndex === 1;
      const germanAgo = stateIndex === 1 || stateIndex === 2;
      const expectedReceipt = fullGerman ? "Belege" : "Receipts";
      const expectedScreened = fullGerman ? "Aussortiert" : "Screened out";
      const expectedAgo = germanAgo ? "gerade eben" : "just now";
      const expectedLocale = stateIndex === 3 ? "en" : stateIndex === 0 ? "en" : "de";

      expect(activeFormatLocale(), at).toBe(expectedLocale);
      if (stateIndex !== 0) {
        expect(activeFormatZone(), at).toBe(stateIndex === 3 ? "Europe/Zurich" : "UTC");
      }
      expect(placeLabel("ohmail/Receipts"), at).toBe(expectedReceipt);
      expect(placeLabel("ohmail/Screened"), at).toBe(expectedScreened);
      expect(placeTable.receipts, at).toBe(expectedReceipt);
      expect(placeTable.screened, at).toBe(expectedScreened);
      // A custom path has no view: its leaf is the name, in every language and every state.
      expect(placeLabel(custom), at).toBe("Plan");
      const ago = agoStamp(NOON_ISO, NOW);
      expect(ago.rel, at).toBe(expectedAgo);
      expect(agoTable.justNow, at).toBe(expectedAgo);
    }
  } finally {
    setFormatWords(null);
  }
}

describe("the reader language story", () => {
  it("holds the words of a seed that starts at fifteen", () => {
    walk(15);
  });

  it("holds the words of a seed that starts at forty-one", () => {
    walk(41);
  });
});

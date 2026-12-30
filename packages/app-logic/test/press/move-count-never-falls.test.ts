/**
 * THE NUMBER A PRESS'S SENTENCES GIVE NEVER GOES DOWN. A screening press says what came so far while
 * its pass files the older mail; a later running sentence below a number already said would read as
 * fewer letters moved than the one before. It says the sentence without a number instead, and the
 * last sentence, once the pass is through, keeps saying the whole number.
 */
import { describe, expect, it, vi } from "vitest";
import { pressReading } from "../../src/press/press-reading.js";
import type { ContactChoice } from "../../src/press/contact-screening.js";
import type { ScreeningPlan, SenderScreening } from "../../src/press/sender-screening.js";

const ctl = vi.hoisted(() => ({
  shown: [] as string[][],
  verdict: { key: "applying" as "applying" | "none", count: 0 },
  watching: [] as Array<(state: string) => void>,
}));

vi.mock("../../src/press/press-verdict.js", () => ({
  retroOf: () => "applying",
  screeningReadBack: () => ({ verdict: ctl.verdict }),
  screeningShown: () => ctl.shown.shift() ?? [],
  verdictSentence: (
    say: (key: string, values?: Record<string, number>) => string,
    verdict: { key: string; count: number },
  ) =>
    say(verdict.key === "applying" ? "verdictApplying" : `verdict${verdict.key}`, { count: verdict.count }),
}));

const letters = (many: number) => Array.from({ length: many }, (_, i) => `letter-${i}`);

type Sentence = { key: string; count?: number };

function pressReadingOf(sentences: Sentence[]) {
  const input = {
    engine: { verbRead: () => ({ list: () => [], get: () => undefined }) },
    press: {
      pressWatch: {
        watch: (w: { ruleIds: string[]; done: (state: string) => void }) => ctl.watching.push(w.done),
      },
    },
    consent: {},
    demo: false,
    seedId: "seed",
    address: "post@kestrel.example",
    scope: "sender",
    dest: "news",
    ownAddresses: [],
    t: (key: string, values?: Record<string, string | number | undefined>) => {
      sentences.push({ key, count: typeof values?.count === "number" ? values.count : undefined });
      return key;
    },
    toast: () => {},
  } as unknown as ContactChoice;
  const sender = {
    address: "post@kestrel.example",
    domain: "kestrel.example",
    key: "post@kestrel.example",
    scopes: { sender: { messages: [] } },
  } as unknown as SenderScreening;
  const plan = { retro: true, wanted: "ohmail/News" } as unknown as ScreeningPlan;
  return {
    reading: pressReading(input, sender, true, plan),
    /** The armed watch says its pass is through. */
    finish: () => ctl.watching.at(-1)?.("done"),
  };
}

describe("the number of moved letters never goes down", () => {
  it("a running sentence below the number already said says no number", () => {
    const sentences: Sentence[] = [];
    ctl.shown = [[], letters(51)];
    ctl.verdict = { key: "applying", count: 1 };
    const { reading, finish } = pressReadingOf(sentences);
    reading.say("toastRuled", { sender: "Kestrel", place: "News", count: 51 });
    finish();
    expect(sentences).toEqual([
      { key: "screening.toastCheckingOlder", count: 51 },
      { key: "screening.verdictApplyingRest" },
    ]);
  });

  it("a running sentence with a higher number says it", () => {
    const sentences: Sentence[] = [];
    ctl.shown = [[], letters(3)];
    ctl.verdict = { key: "applying", count: 7 };
    const { reading, finish } = pressReadingOf(sentences);
    reading.say("toastRuled", { sender: "Kestrel", place: "News", count: 3 });
    finish();
    expect(sentences).toEqual([
      { key: "screening.toastCheckingOlder", count: 3 },
      { key: "screening.verdictApplying", count: 7 },
    ]);
  });

  it("the last sentence says the whole number once the pass is through", () => {
    const sentences: Sentence[] = [];
    ctl.shown = [[], letters(83)];
    ctl.verdict = { key: "none", count: 0 };
    const { reading, finish } = pressReadingOf(sentences);
    reading.whenFiled("toastRuled", { sender: "Kestrel", place: "News", count: 51 });
    finish();
    expect(sentences).toEqual([{ key: "screening.toastRuled", count: 83 }]);
  });

  it("a press on another sender starts anew and may say a lower number", () => {
    const first: Sentence[] = [];
    ctl.shown = [[], letters(51)];
    ctl.verdict = { key: "applying", count: 1 };
    const one = pressReadingOf(first);
    one.reading.say("toastRuled", { sender: "Kestrel", place: "News", count: 51 });
    one.finish();
    expect(first[1]).toEqual({ key: "screening.verdictApplyingRest" });

    const second: Sentence[] = [];
    ctl.shown = [[], letters(3)];
    ctl.verdict = { key: "applying", count: 1 };
    const two = pressReadingOf(second);
    two.reading.say("toastRuled", { sender: "Birch", place: "News", count: 3 });
    expect(second[0]).toEqual({ key: "screening.toastCheckingOlder", count: 3 });
  });
});

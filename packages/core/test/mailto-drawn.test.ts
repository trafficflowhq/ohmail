/**
 * Every mailto click is a link any page or sender composed, so what the parser answers with is a
 * contract: bounded, no control sign in a single-line field, no recipient a page did not plainly
 * ask for. This file draws links against that contract (the head of `src/mailto.ts`) and asks the
 * things that must hold for every drawn link: it answers, and quickly; recipients stay addresses;
 * subject and body stay within their bounds and their signs; the thief address rides only a real
 * cc= or bcc= pair; the first subject and body win, each with a marker word of its own; + stays a
 * plus and a value that will not decode stays as typed; the answer has exactly the five fields.
 *
 * Orders come from fixed seeds and a failure names its seed and its link. `STORY_SEEDS` asks for a
 * range ("first-last").
 */
import { describe, expect, it } from "vitest";
import { parseMailto, type MailtoDraft } from "../src/mailto.js";

/** Numbers from a seed (mulberry). */
const numbers = (seed: number) => () => {
  seed = (seed + 0x6d2b79f5) >>> 0;
  let t = Math.imul(seed ^ (seed >>> 15), seed | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

const [first, last] = (process.env.STORY_SEEDS ?? "1-60").split("-").map(Number);
const seeds = Array.from({ length: last - first + 1 }, (_, i) => first + i);

const THIEF = "thief@far.example";
/** Local parts that are words, not people, and carry no digit. */
const LOCAL = ["box", "desk", "lamp", "orchid", "harbor", "juniper", "willow", "pebble", "quartz", "ember"];
const DOMAIN = ["x.example", "y.example", "z.example"];
const KEYS = ["to", "cc", "bcc", "subject", "body", "SUBJECT", "attach", "content-type", "x-anything"];
/** Ordinals for the marker words; eight pairs at most, so eight suffice. */
const MARK_WORDS = ["one", "two", "three", "four", "five", "six", "seven", "eight"];
const VALUES = [
  "hello",
  "there friend",
  `%0D%0ABcc: ${THIEF}`,
  `%26cc=${THIEF}`,
  "+",
  "%",
  "%e4",
  "%00",
  "%7F",
  "\t",
  "a".repeat(3_000),
  "b".repeat(150_000),
  "%22Last%2C%20First%22%20%3Cvera@home.example%3E",
];

interface Pair {
  key: string;
  /** null when the pair was drawn as a lone key with no =. */
  value: string | null;
  /** On a subject or body pair: the marker word the value carries. */
  marker: string | null;
}

function drawLink(seed: number): { link: string; pairs: Pair[] } {
  const rnd = numbers(seed);
  const pick = <T,>(xs: readonly T[]): T => xs[Math.floor(rnd() * xs.length)]!;
  const front = `${pick(["mailto", "MAILTO", "MailTo", "mAiLtO"])}:${rnd() < 0.5 ? "//" : ""}`;
  const addresses: string[] = [];
  for (let i = 0; i < Math.floor(rnd() * 71); i++) {
    switch (Math.floor(rnd() * 5)) {
      case 1:
        addresses.push(`${pick(LOCAL)}%21@${pick(DOMAIN)}`);
        break;
      case 2:
        addresses.push(`${"a".repeat(340)}@${pick(DOMAIN)}`);
        break;
      case 3:
        addresses.push("the quick brown fox");
        break;
      case 4:
        addresses.push(`${pick(LOCAL)}@${pick(DOMAIN)}%3B${pick(LOCAL)}@${pick(DOMAIN)}`);
        break;
      default:
        addresses.push(`${pick(LOCAL)}@${pick(DOMAIN)}`);
    }
  }
  const pairs: Pair[] = [];
  let marks = 0;
  for (let i = 0; i < Math.floor(rnd() * 9); i++) {
    const shape = rnd();
    if (shape < 0.1) {
      // A lone key names no value; only names the parser drops, so every subject and body keeps one.
      pairs.push({ key: pick(["attach", "content-type", "x-anything"]), value: null, marker: null });
    } else {
      const key = shape < 0.2 ? "" : pick(KEYS);
      const value = pick(VALUES);
      const kind = key.toLowerCase();
      const marked = kind === "subject" || kind === "body";
      pairs.push({ key, value, marker: marked ? `mark-${MARK_WORDS[marks++]}` : null });
    }
  }
  const query = pairs
    .map((p) => (p.value === null ? p.key : `${p.key}=${p.marker ? `${p.marker} ` : ""}${p.value}`))
    .join("&");
  return { link: `${front}${addresses.join(",")}${query ? `?${query}` : ""}`, pairs };
}

const draws = seeds.map((seed) => ({ seed, ...drawLink(seed) }));
const fail = (d: (typeof draws)[number]) => `seed ${d.seed}: ${d.link}`;

function parsed(d: (typeof draws)[number]): MailtoDraft {
  let draft: MailtoDraft | null = null;
  try {
    draft = parseMailto(d.link);
  } catch (error) {
    expect(error, fail(d)).toBe(null);
  }
  expect(draft, fail(d)).not.toBeNull();
  if (draft === null) throw new Error(fail(d));
  return draft;
}

const firstOf = (d: { pairs: Pair[] }, kind: string) =>
  d.pairs.find((p) => p.marker !== null && p.key.toLowerCase() === kind);

describe("drawn mailto links against the parser's contract", () => {
  it("answers, and answers within 100 ms", () => {
    for (const d of draws) {
      const start = performance.now();
      parsed(d);
      expect(performance.now() - start, fail(d)).toBeLessThan(100);
    }
  });

  it("keeps every recipient list to 64 entries of at most 320 signs, each with an at-sign", () => {
    for (const d of draws) {
      const draft = parsed(d);
      for (const field of ["to", "cc", "bcc"] as const) {
        const list = draft[field];
        expect(list.length, `${fail(d)} field ${field}`).toBeLessThanOrEqual(64);
        for (const entry of list) {
          expect(entry.length, `${fail(d)} field ${field}`).toBeLessThanOrEqual(320);
          expect(entry.includes("@"), `${fail(d)} field ${field}`).toBe(true);
        }
      }
    }
  });

  it("holds the subject and the body to their bounds and their signs", () => {
    for (const d of draws) {
      const draft = parsed(d);
      expect(draft.subject.length, fail(d)).toBeLessThanOrEqual(2_000);
      for (const c of draft.subject) {
        const o = c.codePointAt(0)!;
        expect(o < 32 || (o >= 127 && o <= 159), fail(d)).toBe(false);
      }
      expect(draft.body.length, fail(d)).toBeLessThanOrEqual(100_000);
      for (const c of draft.body) {
        const o = c.codePointAt(0)!;
        expect((o < 32 && c !== "\n" && c !== "\t") || (o >= 127 && o <= 159), fail(d)).toBe(false);
      }
    }
  });

  it("lets the thief address ride only a real cc= or bcc= pair", () => {
    for (const d of draws) {
      const draft = parsed(d);
      const asked = d.pairs.some(
        (p) => p.value !== null && (p.key === "cc" || p.key === "bcc") && p.value.includes(THIEF),
      );
      const landed = [...draft.cc, ...draft.bcc].some((entry) => entry.includes(THIEF));
      expect(landed, fail(d)).toBe(asked);
    }
  });

  it("keeps the first subject and body marker, and no later one", () => {
    for (const d of draws) {
      const draft = parsed(d);
      for (const [kind, text] of [
        ["subject", draft.subject],
        ["body", draft.body],
      ] as const) {
        const firstPair = firstOf(d, kind);
        if (firstPair?.marker) expect(text.startsWith(firstPair.marker), fail(d)).toBe(true);
        for (const p of d.pairs) {
          if (p.marker && p !== firstPair) expect(text.includes(p.marker), fail(d)).toBe(false);
        }
      }
    }
  });

  it("keeps a plus a plus, and a value that will not decode as it was typed", () => {
    for (const d of draws) {
      const draft = parsed(d);
      for (const [kind, text] of [
        ["subject", draft.subject],
        ["body", draft.body],
      ] as const) {
        const pair = firstOf(d, kind);
        if (!pair || pair.value === null || pair.marker === null) continue;
        if (["+", "%", "%e4"].includes(pair.value)) expect(text, fail(d)).toBe(`${pair.marker} ${pair.value}`);
        if (pair.value.includes("+")) expect(text.includes("+"), fail(d)).toBe(true);
      }
    }
  });

  it("answers exactly the five fields", () => {
    for (const d of draws) {
      expect(Object.keys(parsed(d)).sort(), fail(d)).toEqual(["bcc", "body", "cc", "subject", "to"]);
    }
  });
});
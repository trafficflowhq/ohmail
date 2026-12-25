import { expect, it } from "vitest";
import { peopleOfHeader } from "../src/address-header.js";

/**
 * Address lines drawn from a seed, then read by the two readers that must agree. Every drawn line is checked
 * against how it was drawn: a line of good entries names exactly whom it drew, in order; a line with one bad
 * piece names nobody; two lines give the union, or nobody. Every failure names its seed and its line.
 */

/** Numbers from a seed (mulberry). */
const numbers = (seed: number) => () => {
  seed = (seed + 0x6d2b79f5) >>> 0;
  let t = Math.imul(seed ^ (seed >>> 15), seed | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

/** The addresses a drawn line is built from; every answer must be one of these, lower cased. */
const POOL = ["Front@Home.example", "info@post.example", "desk@Shop.example", "Office@Desk.example"];
const LOWER_POOL = POOL.map((a) => a.toLowerCase());
const NAMES = ["Front Desk", "Post Room", "The Desk", "Office Hours"];
const GROUP_NAMES = ["Team", "Office"];

const pick = (rnd: () => number, list: readonly string[]): string => list[Math.floor(rnd() * list.length)]!;

/** One entry of a drawn line: a shape the grammar accepts, and the addresses it draws. */
type Entry = { text: string; people: string[] };

function drawEntry(rnd: () => number): Entry {
  const address = pick(rnd, POOL);
  switch (Math.floor(rnd() * 7)) {
    case 0:
      return { text: address, people: [address] };
    case 1:
      return { text: `${pick(rnd, NAMES)} <${address}>`, people: [address] };
    case 2:
      return { text: `"Desk, Front" <${address}>`, people: [address] };
    case 3:
      return { text: `${pick(rnd, NAMES)} (a note) <${address}>`, people: [address] };
    case 4: {
      const other = pick(rnd, POOL.filter((a) => a !== address));
      return { text: `${pick(rnd, GROUP_NAMES)}: ${address}, ${other};`, people: [address, other] };
    }
    case 5:
      return { text: `=?utf-8?q?Desk?= <${address}>`, people: [address] };
    default:
      return { text: `"The \"Desk\"" <${address}>`, people: [address] };
  }
}

/** One bad piece put into a drawn line, at one place. */
function breakLine(rnd: () => number, entries: Entry[], text: string): string {
  const kind = pick(rnd, [
    "an unclosed quote",
    "an unclosed comment",
    "a second address in an unquoted name",
    "a ; outside a group",
    "a : after an address",
    "an address with a space",
    "an address with two @",
    "an address without a dot in its domain",
    "an address longer than 320 signs",
    "a direction mark inside an address",
  ]);
  switch (kind) {
    case "an unclosed quote":
    case "an unclosed comment":
      // At the end of the line, so nothing after it can close it again.
      return text + (kind === "an unclosed quote" ? `"` : " (a note");
    default: {
      const at = Math.floor(rnd() * entries.length);
      const entry = entries[at]!;
      const target = entry.people[0]!;
      const withEntry = (next: string): string => entries.map((e, i) => (i === at ? next : e.text)).join(", ");
      const withAddress = (next: string): string => withEntry(entry.text.replace(target, next));
      switch (kind) {
        case "a second address in an unquoted name": {
          const other = pick(rnd, POOL.filter((a) => a !== target));
          return withEntry(`${other} <${target}>`);
        }
        case "an address with a space":
          // Still holds an @, so the grammar reads it as an address it cannot reach.
          return withAddress((a) => a.replace(".", " "));
        case "an address with two @":
          return withAddress((a) => a.replace("@", "@@"));
        case "an address without a dot in its domain":
          return withAddress((a) => a.replace(/\.[a-z]+$/u, ""));
        case "an address longer than 320 signs":
          return withAddress((a) => "x".repeat(325) + a.slice(a.indexOf("@")));
        case "a direction mark inside an address":
          return withAddress((a) => `${a}${String.fromCharCode(8238)}`);
        case "a : after an address":
          return withAddress((a) => `${a}:`);
        default:
          // "a ; outside a group": appended after one entry.
          return withAddress((a) => `${a};`);
      }
    }
  }
}

/** One drawn line: its text, the addresses it drew, and whether a bad piece was put in. */
type DrawnLine = { text: string; people: string[]; bad: boolean };

function drawLine(rnd: () => number): DrawnLine {
  const entries = Array.from({ length: 1 + Math.floor(rnd() * 6) }, () => drawEntry(rnd));
  const people = entries.flatMap((e) => e.people);
  const text = entries.map((e) => e.text).join(", ");
  const bad = rnd() < 1 / 3;
  return { text: bad ? breakLine(rnd, entries, text) : text, people, bad };
}

const seeds = (): number[] => {
  const range = process.env.STORY_SEEDS;
  if (range === undefined) return [11, 12];
  const [first, last] = range.split("-").map((s) => Number(s));
  return Array.from({ length: last - first + 1 }, (_, i) => first + i);
};

/** Reads one line and answers at once; a throw fails with the line named. */
function readOne(lines: readonly string[], when: string) {
  const started = Date.now();
  let people: ReturnType<typeof peopleOfHeader>;
  try {
    people = peopleOfHeader(lines);
  } catch (error) {
    expect.fail(`threw at ${when}: ${String(error)}`);
  }
  expect(Date.now() - started, `slower than 250 ms at ${when}`).toBeLessThan(250);
  return people;
}

for (const seed of seeds()) {
  it(`a drawn line is read as it was drawn, seed ${seed}`, () => {
    const rnd = numbers(seed);
    for (let round = 1; round <= 5; round++) {
      const line = drawLine(rnd);
      const when = `seed ${seed}, line ${round}: ${JSON.stringify(line.text)}`;
      const people = readOne([line.text], when);
      const found = people.map((p) => p.address);
      if (line.bad) {
        expect(found, `a line with a bad piece must name nobody, but named ${found.join(", ")} at ${when}`).toEqual([]);
      } else {
        // The same address drawn twice is still named once, at its first place.
        expect(found, when).toEqual([...new Set(line.people.map((a) => a.toLowerCase()))]);
      }
      const seen = new Set<string>();
      for (const address of found) {
        expect(seen.has(address), `the same address twice at ${when}`).toBe(false);
        seen.add(address);
        expect(LOWER_POOL.includes(address), `not from the pool at ${when}`).toBe(true);
        expect(address, `not lower case at ${when}`).toBe(address.toLowerCase());
      }
    }
    const first = drawLine(rnd);
    const second = drawLine(rnd);
    const both = readOne([first.text, second.text], `seed ${seed}, the pair`);
    const pair = `seed ${seed}, the pair: ${JSON.stringify([first.text, second.text])}`;
    const union = [...new Set([...first.people, ...second.people].map((a) => a.toLowerCase()))];
    if (first.bad || second.bad) expect(both.map((p) => p.address), pair).toEqual([]);
    else expect(both.map((p) => p.address), pair).toEqual(union);
  });
}
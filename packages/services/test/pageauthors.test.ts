import { describe, expect, it, vi } from "vitest";
import type { EmailAddress } from "@ohmail/wire";
import { headerFacts, type HeaderFacts } from "../src/dto/header-people.js";

const parser = vi.hoisted(() => vi.fn());
vi.mock("@trafficflow/core/mail", async (importOriginal) => {
  const real = await importOriginal<typeof import("@trafficflow/core/mail")>();
  parser.mockImplementation(real.peopleOfHeader);
  return { ...real, peopleOfHeader: parser };
});

/** Local shape with the coming cache argument, so the same calls run before and after the change. */
const readFacts: (facts: HeaderFacts, cache?: Map<string, EmailAddress[]>) => ReturnType<typeof headerFacts> = headerFacts;

const one = "Desk One <first@alpha.invalid>";
const two = "Desk Two <second@beta.invalid>";
const row = (from: unknown, index: number): HeaderFacts =>
  ({ from, replyTo: null, answers: [`<answer-${index}@answers.invalid>`] });

describe("a page of letters reads each repeated From line once", () => {
  it("parses each distinct line once, and a fresh map parses again", () => {
    const pairs: HeaderFacts[] = [
      row([one], 1), row([two], 2),
      row(JSON.stringify([one]), 3), row(JSON.stringify([two]), 4),
      row([one], 5), row([two], 6),
    ];
    const uncached = pairs.map((f) => readFacts(f));
    parser.mockClear();
    const cache = new Map<string, EmailAddress[]>();
    const cached = pairs.map((f) => readFacts(f, cache));
    expect(parser).toHaveBeenCalledTimes(2);
    expect(cache.size).toBe(2);
    expect(cached).toEqual(uncached);
    parser.mockClear();
    const fresh = new Map<string, EmailAddress[]>();
    expect(pairs.map((f) => readFacts(f, fresh))).toEqual(uncached);
    expect(parser).toHaveBeenCalledTimes(2);
  });

  it("hands out separate copies of cached authors", () => {
    parser.mockClear();
    const shared: HeaderFacts = { from: [`${one}, ${two}`], replyTo: null, answers: null };
    const cache = new Map<string, EmailAddress[]>();
    const first = readFacts(shared, cache);
    const second = readFacts(shared, cache);
    expect(parser).toHaveBeenCalledTimes(1);
    expect(second).toEqual(first);
    expect(first.authors).toHaveLength(2);
    expect(second.authors).not.toBe(first.authors);
    expect(second.authors?.[0]).not.toBe(first.authors?.[0]);
    expect(readFacts({ from: null, replyTo: null, answers: null })).toEqual({});
  });
});
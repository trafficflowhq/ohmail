import { describe, expect, it, vi } from "vitest";
import type { EmailAddress } from "@ohmail/wire";
import { headerFacts, type HeaderFacts } from "../src/dto/header-people.js";

const parser = vi.hoisted(() => vi.fn());
vi.mock("@trafficflow/core/mail", async (importOriginal) => {
  const real = await importOriginal<typeof import("@trafficflow/core/mail")>();
  parser.mockImplementation(real.peopleOfHeader);
  return { ...real, peopleOfHeader: parser };
});

const readFacts: (facts: HeaderFacts, cache?: Map<string, EmailAddress[]>) => ReturnType<typeof headerFacts> = headerFacts;

const fromLine = "Desk One <first@alpha.invalid>";
const replyLines = ["Desk Two <second@beta.invalid>", "Desk Three <third@gamma.invalid>"];

/** A page of letters: every row names the same From line, the Reply-To lines alternate between two rows. */
const page: HeaderFacts[] = [0, 1, 2, 3, 4, 5].map((i) => ({
  from: [fromLine],
  replyTo: i % 2 === 0 ? [replyLines[0]] : JSON.stringify([replyLines[1]]),
  answers: null,
}));

describe("a sync page parses each repeated contact line once", () => {
  it("parses six rows' From and Reply-To lines three times, not seven", () => {
    const uncached = page.map((f) => readFacts(f));
    parser.mockClear();
    const cache = new Map<string, EmailAddress[]>();
    const cached = page.map((f) => readFacts(f, cache));
    expect(parser).toHaveBeenCalledTimes(3);
    expect(cached).toEqual(uncached);
    expect(cached[2]!.replyTo).not.toBe(cached[0]!.replyTo);
    expect(cached[2]!.replyTo[0]).not.toBe(cached[0]!.replyTo[0]);
  });

  it("parses one line shared by From and Reply-To once", () => {
    const shared: HeaderFacts = { from: [fromLine], replyTo: [fromLine], answers: null };
    const expected = readFacts(shared);
    parser.mockClear();
    const got = readFacts(shared, new Map<string, EmailAddress[]>());
    expect(parser).toHaveBeenCalledTimes(1);
    expect(got.replyTo).toEqual(expected.replyTo);
  });
});
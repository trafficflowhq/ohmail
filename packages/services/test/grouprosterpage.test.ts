import { describe, expect, it, vi } from "vitest";
import type { EmailAddress } from "@ohmail/wire";
import { openGroups } from "../src/dto/header-people.js";

const parser = vi.hoisted(() => vi.fn());
vi.mock("@trafficflow/core/mail", async (importOriginal) => {
  const real = await importOriginal<typeof import("@trafficflow/core/mail")>();
  parser.mockImplementation(real.peopleOfHeader);
  return { ...real, peopleOfHeader: parser };
});

const openWithCache: (people: EmailAddress[], stored: unknown, cache?: Map<string, EmailAddress[]>) => EmailAddress[] = openGroups;

/** One group line the way ingest stores it: a name, then every member, then the closing semicolon. */
const groupLine = (size: number): string => {
  const members = Array.from({ length: size }, (_, i) => `member${i} <team${i}@example.invalid>`);
  return `Team: ${members.join(", ")};`;
};

describe("a page of letters reads each repeated recipient group once", () => {
  it("parses six rows sharing three group lines three times, not six", () => {
    const sizes = [2, 4, 2, 8, 4, 8];
    const entries: EmailAddress[] = [{ name: "Team", address: "" }];
    const stored = (i: number): unknown => {
      const line = groupLine(sizes[i]!);
      return i % 2 === 0 ? [line] : JSON.stringify([line]);
    };
    const plain = sizes.map((_, i) => openGroups(entries, stored(i)));
    parser.mockClear();
    const cache = new Map<string, EmailAddress[]>();
    const shared = sizes.map((_, i) => openWithCache(entries, stored(i), cache));
    expect(parser).toHaveBeenCalledTimes(3);
    expect(shared).toEqual(plain);
    expect(shared.map((people) => people.length)).toEqual(sizes);
    expect(shared[2]).not.toBe(shared[0]);
    expect(shared[2]![0]).not.toBe(shared[0]![0]);
  });

  it("returns the stored list untouched when no entry is a group", () => {
    parser.mockClear();
    const plainList: EmailAddress[] = [{ name: "Plain", address: "plain@example.invalid" }];
    const stored = [groupLine(2)];
    expect(openWithCache(plainList, stored, new Map<string, EmailAddress[]>())).toBe(plainList);
    expect(parser).not.toHaveBeenCalled();
  });
});
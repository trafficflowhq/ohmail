import { describe, expect, it, vi } from "vitest";
import type { EntityReader } from "@ohmail/client-engine";
import { calendarInviteeSuggestions } from "../../src/calendar/invitee-suggestions.js";

const { book } = vi.hoisted(() => ({
  book: [
    {
      address: "leone.weber@example.test",
      name: "Le\u0301onie Weber",
      count: 1,
      lastAt: 1,
      evidence: "we_wrote" as const,
    },
    {
      address: "bjoern.frei@example.test",
      name: "Bjo\u0308rn Frei",
      count: 1,
      lastAt: 1,
      evidence: "we_wrote" as const,
    },
  ],
}));

vi.mock("@ohmail/client-engine", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@ohmail/client-engine")>()),
  addressBook: () => book,
}));

const reader = {} as EntityReader;
const suggest = calendarInviteeSuggestions as (
  r: EntityReader,
  t: string,
  x: readonly string[],
  m?: string,
) => { name: string; address: string }[];

describe("accent-keyed quick add", () => {
  it("matches a precomposed query against a combining-accent book entry", () => {
    const result = suggest(reader, "Léonie", [], "quick");
    expect(result).toHaveLength(1);
    expect(result[0].name).toBe("Le\u0301onie Weber");
    expect(result[0].address).toBe("leone.weber@example.test");
  });

  it("matches a precomposed query against an umlaut combining-accent entry", () => {
    const result = suggest(reader, "Björn", [], "quick");
    expect(result).toHaveLength(1);
    expect(result[0].name).toBe("Bjo\u0308rn Frei");
    expect(result[0].address).toBe("bjoern.frei@example.test");
  });

  it("still returns nothing for a partial query", () => {
    expect(suggest(reader, "Léo", [], "quick")).toEqual([]);
  });
});

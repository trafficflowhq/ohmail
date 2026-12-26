import { describe, expect, it, vi } from "vitest";
import type { EntityReader } from "@ohmail/client-engine";
import { calendarInviteeSuggestions } from "../../src/calendar/invitee-suggestions.js";

// Only the book source is mocked; the suggestion arm runs for real.
const { book } = vi.hoisted(() => ({
  book: [
    {
      address: "jose.silva@example.test",
      name: "Jose\u0301 Silva",
      count: 2,
      lastAt: 0,
      evidence: "we_wrote" as const,
    },
    {
      address: "ana.soto@example.test",
      name: "Ana Jos\u00e9 Soto",
      count: 1,
      lastAt: 0,
      evidence: "we_wrote" as const,
    },
    {
      address: "lea.muller@example.test",
      name: "Lea Mu\u0308ller",
      count: 1,
      lastAt: 0,
      evidence: "we_wrote" as const,
    },
  ],
}));

vi.mock("@ohmail/client-engine", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@ohmail/client-engine")>()),
  addressBook: () => book,
}));

const reader = {} as EntityReader;
const names = (typed: string) => calendarInviteeSuggestions(reader, typed, []).map((person) => person.name);

describe("guest phrase with a typed accent", () => {
  it("reaches both spellings of the accent in a multiword query", () => {
    expect(names("Jos\u00e9 S")).toEqual(["Jose\u0301 Silva", "Ana Jos\u00e9 Soto"]);
    expect(names("jose\u0301  s")).toEqual(["Jose\u0301 Silva", "Ana Jos\u00e9 Soto"]);
  });

  it("keeps word boundaries and still reaches a decomposed name", () => {
    expect(names("Lea Mu")).toEqual(["Lea Mu\u0308ller"]);
    expect(names("ea Mu")).toEqual([]);
  });
});

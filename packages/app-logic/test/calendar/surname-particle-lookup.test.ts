import { describe, expect, it, vi } from "vitest";
import type { EntityReader } from "@ohmail/client-engine";
import { calendarInviteeSuggestions } from "../../src/calendar/invitee-suggestions.js";

// Only the book source is mocked; the real matchAddresses runs.
const { book } = vi.hoisted(() => ({
  book: [
    {
      address: "julia.vandermeer@example.test",
      name: "Julia van der Meer",
      count: 1,
      lastAt: 0,
      evidence: "we_wrote" as const,
    },
    {
      address: "nora.ivandoran@example.test",
      name: "Nora Ivan Doran",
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

describe("surname particle lookup", () => {
  it("reaches a surname after a particle when typing further words", () => {
    expect(names("van d")).toEqual(["Julia van der Meer"]);
    expect(names("VAN  DER m")).toEqual(["Julia van der Meer"]);
  });

  it("never matches inside a later word", () => {
    // "an" inside "Ivan" must not surface Nora Ivan Doran for a word prefix.
    expect(names("van d")).not.toContain("Nora Ivan Doran");
  });

  it("still finds the guest by the original first-name prefix", () => {
    expect(names("julia van")).toEqual(["Julia van der Meer"]);
  });
});

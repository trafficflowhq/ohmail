import { describe, expect, it, vi } from "vitest";
import type { EntityReader } from "@ohmail/client-engine";
import { calendarInviteeSuggestions } from "../../src/calendar/invitee-suggestions.js";

// Only the book source is mocked; the real matchAddresses runs.
const { book } = vi.hoisted(() => ({
  book: [
    {
      address: "lena.eichspan@example.test",
      name: "Lena Eichspan",
      count: 2,
      lastAt: 0,
      evidence: "we_wrote" as const,
    },
    {
      address: "lena.engel@example.test",
      name: "Lena Engel",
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

describe("calendar invitee suggestions", () => {
  it("offers every guest the typed first name and surname start can reach", () => {
    expect(names(" Lena  E ")).toEqual(["Lena Eichspan", "Lena Engel"]);
    expect(names("lena eichspan")).toEqual(["Lena Eichspan"]);
  });

  it("still finds a guest by a single surname token", () => {
    expect(names("eich")).toEqual(["Lena Eichspan"]);
  });
});

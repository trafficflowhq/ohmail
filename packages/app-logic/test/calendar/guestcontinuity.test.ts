import { describe, expect, it, vi } from "vitest";
import type { EntityReader } from "@ohmail/client-engine";
import { calendarInviteeSuggestions } from "../../src/calendar/invitee-suggestions.js";

// Only the book source is mocked; the real matchAddresses runs.
const { book } = vi.hoisted(() => ({
  book: [
    {
      address: "a@example.test",
      name: "Anna ΚΩΣΤΑΣ",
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

describe("a Greek guest stays in the list as the name grows", () => {
  it("keeps the guest matched from the first letter to a multiword start", () => {
    expect(names("ΚΩ")).toEqual(["Anna ΚΩΣΤΑΣ"]);
    expect(names("ΚΩΣ")).toEqual(["Anna ΚΩΣΤΑΣ"]);
    expect(names("ΚΩΣΤ")).toEqual(["Anna ΚΩΣΤΑΣ"]);
    expect(names("Anna ΚΩΣ")).toEqual(["Anna ΚΩΣΤΑΣ"]);
  });

  it("still does not match from the middle of the name", () => {
    expect(names("ΩΣ")).toEqual([]);
  });
});

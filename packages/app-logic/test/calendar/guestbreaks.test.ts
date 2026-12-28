import { describe, expect, it, vi } from "vitest";
import type { EntityReader } from "@ohmail/client-engine";
import { calendarInviteeSuggestions } from "../../src/calendar/invitee-suggestions.js";

const { book } = vi.hoisted(() => ({
  book: {
    entries: [] as {
      address: string;
      name: string;
      count: number;
      lastAt: number;
      evidence: "we_wrote";
    }[],
  },
}));

vi.mock("@ohmail/client-engine", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@ohmail/client-engine")>()),
  addressBook: () => book.entries,
}));

const reader = {} as EntityReader;
const suggest = calendarInviteeSuggestions as (
  r: EntityReader,
  t: string,
  x: readonly string[],
  m?: string,
) => { name: string; address: string }[];

function withEntry(name: string) {
  book.entries = [{ address: "leone.weber@example.test", name, count: 1, lastAt: 1, evidence: "we_wrote" }];
}

describe("quick add across an invisible line break", () => {
  it("matches a plain query against a stored name with a soft hyphen", () => {
    withEntry("Le\u00adonie Weber");
    const result = suggest(reader, "Leonie", [], "quick");
    expect(result).toHaveLength(1);
    expect(result[0].name).toBe("Le\u00adonie Weber");
    expect(result[0].address).toBe("leone.weber@example.test");
  });

  it("matches a plain query against a stored name with a zero width space", () => {
    withEntry("Le\u200bonie Weber");
    const result = suggest(reader, "Leonie", [], "quick");
    expect(result).toHaveLength(1);
    expect(result[0].name).toBe("Le\u200bonie Weber");
    expect(result[0].address).toBe("leone.weber@example.test");
  });

  it("still offers nobody for a partial name", () => {
    withEntry("Leonie Weber");
    expect(suggest(reader, "Leoni", [], "quick")).toEqual([]);
  });
});

import { describe, expect, it } from "vitest";
import type { EntityReader } from "@ohmail/client-engine";
import { calendarInviteeLookup } from "../../src/calendar/invitee-suggestions.js";

/** The real address book, fed one local message that names one person. */
function readerFor(name: string) {
  const rows = [
    { from: { name, address: "n@example.test" }, authVerdict: "pass", date: "2026-12-21", folder: "Inbox" },
  ];
  return { list: (type: string) => (type === "message" ? rows : []) } as unknown as EntityReader;
}

function quickFor(name: string, query: string) {
  return calendarInviteeLookup(readerFor(name), [])(query, "quick");
}

describe("finding a contact by full first name in quick add", () => {
  it("finds a stored name spelled with the plain sigma when typed with the final one", () => {
    const picked = calendarInviteeLookup(readerFor("Νίκος Δ"), [])("Νίκοσ");
    const quick = quickFor("Νίκος Δ", "Νίκοσ");
    expect(picked).toHaveLength(1);
    expect(quick).toHaveLength(1);
    expect(quick[0]).toEqual(picked[0]);
    expect(quick[0].name).toBe("Νίκος Δ");
    expect(quick[0].address).toBe("n@example.test");
  });

  it("finds a stored name spelled with the final sigma when typed with the plain one", () => {
    const picked = calendarInviteeLookup(readerFor("Νίκοσ Δ"), [])("Νίκος");
    const quick = quickFor("Νίκοσ Δ", "Νίκος");
    expect(picked).toHaveLength(1);
    expect(quick).toHaveLength(1);
    expect(quick[0]).toEqual(picked[0]);
    expect(quick[0].name).toBe("Νίκοσ Δ");
    expect(quick[0].address).toBe("n@example.test");
  });

  it("still offers nobody for a partial first name", () => {
    expect(quickFor("Νίκος Δ", "Νίκ")).toEqual([]);
  });

  it("takes the exact spelling before one the folding makes equal", () => {
    const row = (name: string, address: string, date: string) => ({
      from: { name, address },
      authVerdict: "pass",
      date,
      folder: "Inbox",
    });
    const rows = [
      row("Weiß Ada", "ada@example.test", "2026-12-21"),
      row("Weiß Ada", "ada@example.test", "2026-12-20"),
      row("Weiss Ben", "ben@example.test", "2026-12-01"),
    ];
    const reader = { list: (type: string) => (type === "message" ? rows : []) } as unknown as EntityReader;
    const quick = calendarInviteeLookup(reader, []);
    expect(quick("Weiss", "quick").map((p) => p.address)).toEqual(["ben@example.test"]);
    expect(quick("Weiß", "quick").map((p) => p.address)).toEqual(["ada@example.test"]);
  });

  it("offers nobody when only the folded spelling fits two guests", () => {
    const rows = ["İkbal Yılmaz", "İkbal Demir"].map((name, index) => ({
      from: { name, address: `guest-${index}@example.test` },
      authVerdict: "pass",
      date: "2026-12-21",
      folder: "Inbox",
    }));
    const reader = { list: (type: string) => (type === "message" ? rows : []) } as unknown as EntityReader;
    expect(calendarInviteeLookup(reader, [])("ikbal", "quick")).toEqual([]);
  });
});

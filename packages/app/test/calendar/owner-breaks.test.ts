/** Hidden breaks (soft hyphen, word joiner, zero width space) must not hide a name twin. */
import { describe, expect, it } from "vitest";
import { calendarOwners } from "../../src/calendar/calendar-owners.js";

function ownerOf(connectionId: string): string | undefined {
  return { a: " Home ", b: "Studio" }[connectionId];
}

function twinOf(first: string, second: string) {
  return calendarOwners(
    [
      { id: "a", name: first, connectionId: "a" },
      { id: "b", name: second, connectionId: "b" },
    ],
    ownerOf,
  );
}

describe("calendarOwners with a hidden break in the name", () => {
  it("names both twins whose names only differ by a hidden break", () => {
    const pairs: [string, string][] = [
      ["Work", "Wo\u00adrk"],
      ["Café", "Cafe\u2060\u0301"],
    ];
    for (const [first, second] of pairs) {
      expect([...twinOf(first, second).entries()]).toEqual([
        ["a", "Home"],
        ["b", "Studio"],
      ]);
    }
  });

  it("stays empty when the account label hides the same break", () => {
    const spoken = calendarOwners(
      [
        { id: "a", name: "Work", connectionId: "a" },
        { id: "b", name: "Work", connectionId: "b" },
      ],
      (connectionId) => (connectionId === "a" ? "Wo\u00adrk" : "\u200b"),
    );
    expect([...spoken.entries()]).toEqual([]);
  });

  it("stays empty for plainly different names", () => {
    expect([...twinOf("Work", "Travel").entries()]).toEqual([]);
  });
});

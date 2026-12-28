import { describe, expect, it } from "vitest";
import type { BoundKey } from "@ohmail/app-logic/keys";
import { sheetColumns } from "../../src/keys/sheet/rows.js";
import type { Text } from "../../src/text/index.js";
import searchEn from "../../messages/search.en.json" with { type: "json" };
import searchDe from "../../messages/search.de.json" with { type: "json" };
import calendarEn from "../../messages/calendar.en.json" with { type: "json" };
import calendarDe from "../../messages/calendar.de.json" with { type: "json" };

/** A translator that answers each key with itself and knows no sentence, so group titles read as their keys. */
const identity = Object.assign((key: string) => key, { has: () => false }) as unknown as Text;

function groupsOf(bindings: readonly BoundKey[]) {
  return sheetColumns(bindings, "Ctrl", identity, identity).flat();
}

const groupOf = (all: readonly { title: string }[], title: string) => all.find((g) => g.title === title);

describe("the key sheet keeps one search row per product", () => {
  it("lists and calendar each keep their own search, in English and German", () => {
    for (const [search, calendar] of [
      [searchEn, calendarEn],
      [searchDe, calendarDe],
    ] as const) {
      const all = groupsOf([
        { chord: "/", group: "navigate", place: "lists", label: search.shortcuts.search },
        { chord: "mod+/", group: "navigate", place: "lists", label: search.shortcuts.search },
        {
          chord: "/",
          group: "navigate",
          place: "calendar",
          label: calendar.calendar.search,
          helpOnly: true,
        },
      ]);
      expect(groupOf(all, "group.lists")?.rows).toEqual([
        { label: search.shortcuts.search, keys: [["/"], ["Ctrl", "/"]] },
      ]);
      expect(groupOf(all, "group.calendar")?.rows).toEqual([
        { label: calendar.calendar.search, keys: [["/"]], helpOnly: true },
      ]);
    }
  });

  it("keeps the other product when calendar is the live one, and still folds aliases", () => {
    const all = groupsOf([
      { chord: "/", group: "navigate", place: "calendar", label: calendarEn.calendar.search },
      {
        chord: "/",
        group: "navigate",
        place: "lists",
        label: searchEn.shortcuts.search,
        helpOnly: true,
      },
      { chord: "1", group: "navigate", label: "Ohbox" },
      { chord: "g o", group: "navigate", label: "Ohbox" },
    ]);
    expect(groupOf(all, "group.lists")?.rows).toEqual([
      { label: searchEn.shortcuts.search, keys: [["/"]], helpOnly: true },
    ]);
    expect(groupOf(all, "group.calendar")?.rows).toEqual([
      { label: calendarEn.calendar.search, keys: [["/"]] },
    ]);
    expect(groupOf(all, "group.navigate")?.rows).toEqual([{ label: "Ohbox", keys: [["1"], ["g", "o"]] }]);
  });
});

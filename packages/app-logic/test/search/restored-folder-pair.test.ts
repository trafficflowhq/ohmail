import type { ServerSearchFacets } from "@ohmail/client-engine";
import { describe, expect, it } from "vitest";
import { facetGroupsOf, filterOf, pressOf, storeFiltersOf, withPressed } from "../../src/search/facets.js";
import { filtersFromLink } from "../../src/search/link.js";

/**
 * A restored folder link names one whole path; the offer can carry another path of the same name. Two distinct
 * paths must not both show as the bare leaf: on a collision each side with a path wears its whole path.
 */
const translate = (key: string): string => key;

const facets = (folder: Record<string, number>): ServerSearchFacets => ({
  folder,
  sender: [],
  hasAttachments: { true: 0, false: 0 },
  unread: { true: 0, false: 0 },
});

function shownWith(folder: Record<string, number>, path: string) {
  const pressed = filtersFromLink({ folder: path }, translate);
  const shown = withPressed(
    facetGroupsOf(facets(folder), true, () => [], pressed, translate),
    pressed,
  );
  const group = shown.find((g) => g.group === "folder")!;
  const rows = group.items.map((it) => [
    it.label,
    it.pick.group === "folder" ? it.pick.key : null,
    it.count,
    it.pressed,
  ]);
  return { pressed, group, rows };
}

describe("a restored folder path and an offered path of one name", () => {
  it("gives each of the two paths its whole path as its name, and only the restored one is pressed", () => {
    const { pressed, rows, group } = shownWith({ "Home/Bills": 2 }, "Work/Bills");
    expect(rows).toEqual([
      ["Work/Bills", "Work/Bills", null, true],
      ["Home/Bills", "Home/Bills", 2, false],
    ]);
    const second = group.items[1]!;
    const next = pressOf(pressed, filterOf(second.pick, translate), true);
    expect(storeFiltersOf(next)?.folder).toEqual("Home/Bills");
  });

  it("keeps the original path bytes across two spellings of one accented name", () => {
    const work = "Work/Caf\u00E9";
    const home = "Home/Cafe\u0301";
    const { rows } = shownWith({ [home]: 2 }, work);
    expect(rows).toEqual([
      [work, work, null, true],
      [home, home, 2, false],
    ]);
  });

  it("leaves the one path that is the restored path itself as one pressed chip with its own count", () => {
    const { rows } = shownWith({ "Work/Bills": 2 }, "Work/Bills");
    expect(rows).toEqual([["Bills", "Bills", 2, true]]);
  });
});

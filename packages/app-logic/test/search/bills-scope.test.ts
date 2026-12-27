import { describe, expect, it } from "vitest";
import type { EngineMessage } from "@ohmail/wire";
import { facetGroupsOf, filterOf, pressOf, withPressed } from "../../src/search/facets.js";
import { filtersFromLink } from "../../src/search/link.js";

/**
 * A restored folder link names one whole path; the menu offers leaves. The two must stand apart:
 * only the path's own chip is pressed, the leaf of the same name keeps its own count, and pressing
 * one after the other replaces it instead of clearing it.
 */
const translate = (key: string): string => key;

const letter = (id: string, folder: string): EngineMessage =>
  ({
    id,
    threadId: null,
    folder,
    hasAttachments: false,
    from: { name: null, address: "sender@example.invalid" },
  }) as unknown as EngineMessage;

const rows: readonly EngineMessage[] = [
  letter("row-home", "Home/Bills"),
  letter("row-work", "Work/Bills"),
  letter("row-tax", "Home/Tax"),
];

const leaf = filtersFromLink({ folderLeaf: "Bills" }, translate);
const path = filtersFromLink({ folder: "Work/Bills" }, translate);

describe("a restored folder path and a leaf of one name", () => {
  it("stands the whole path beside the leaf chip, and only the path is pressed", () => {
    const shown = withPressed(
      facetGroupsOf(null, false, () => rows, path, translate),
      path,
    );
    const group = shown.find((g) => g.group === "folder")!;
    expect(
      group.items.map((it) => [it.pick.group === "folder" ? it.pick.key : null, it.count, it.pressed]),
    ).toEqual([
      ["Work/Bills", null, true],
      ["Bills", 2, false],
      ["Tax", 1, false],
    ]);
  });

  it("switches between the leaf and the path both ways, and a second press clears", () => {
    expect(pressOf(leaf, path[0]!, false)).toEqual(path);
    expect(pressOf(path, leaf[0]!, false)).toEqual(leaf);
    const shown = withPressed(
      facetGroupsOf(null, false, () => rows, path, translate),
      path,
    );
    const chip = shown.find((g) => g.group === "folder")!.items[0]!;
    expect(pressOf(path, filterOf(chip.pick, translate), false)).toEqual([]);
    expect(pressOf(leaf, leaf[0]!, false)).toEqual([]);
  });

  it("renames the offered path chip when the leaf filter comes back", () => {
    const shown = withPressed(
      [
        {
          group: "folder",
          items: [
            {
              pick: { group: "folder", key: "Bills", raw: "Work/Bills" },
              label: "Bills",
              count: 1,
              pressed: false,
            },
          ],
        },
      ],
      leaf,
    );
    const group = shown[0]!;
    expect(
      group.items.map((it) => [it.pick.group === "folder" ? it.pick.key : null, it.count, it.pressed]),
    ).toEqual([
      ["Bills", null, true],
      ["Work/Bills", 1, false],
    ]);
  });
});

import { describe, expect, it } from "vitest";
import type { EngineMessage } from "@ohmail/wire";
import { facetGroupsOf, filterOf, storeFiltersOf, withPressed } from "../../src/search/facets.js";
import type { Pressed } from "../../src/search/facets.js";

/**
 * A restored sender chip joins the chips the newer rows already wear. When the restored name is worn by a row too,
 * the two must tell apart: each wears its own address, and each press still sends its own sender.
 */
const translate = (key: string): string => key;

const letter = (id: string, address: string, name: string | null): EngineMessage =>
  ({
    id,
    threadId: null,
    folder: "INBOX",
    hasAttachments: false,
    from: { name, address },
  }) as unknown as EngineMessage;

const restoredOver = (rows: readonly EngineMessage[], pressed: Pressed) =>
  withPressed(
    facetGroupsOf(null, false, () => rows, pressed, translate),
    pressed,
  ).find((g) => g.group === "from")!.items;

describe("the restored sender beside a newer row wearing the same name", () => {
  it("tells the restored sender apart from the row, each by its own address", () => {
    const pressed: Pressed = [{ group: "from", label: "Desk", raw: "east" }];
    const items = restoredOver([letter("letter-1", "west", "Desk")], pressed);
    expect(
      items.map((i) => (i.pick.group === "from" ? [i.label, i.pick.key, i.count, i.pressed] : [])),
    ).toEqual([
      ["east", "east", null, true],
      ["west", "west", 1, false],
    ]);
    expect(storeFiltersOf([filterOf(items[0]!.pick, translate)])).toEqual({ sender: "east" });
    expect(storeFiltersOf([filterOf(items[1]!.pick, translate)])).toEqual({ sender: "west" });
  });

  it("keeps both display names when the newer row wears another name", () => {
    const pressed: Pressed = [{ group: "from", label: "Desk", raw: "east" }];
    const items = restoredOver([letter("letter-1", "west", "Studio")], pressed);
    expect(items.map((i) => i.label)).toEqual(["Desk", "Studio"]);
  });
});

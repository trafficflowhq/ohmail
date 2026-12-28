/** An archive still importing older mail must not let an empty column claim the correspondence is empty. */
import type { AddressModel } from "@ohmail/app-logic/address";
import { expect, it } from "vitest";
import { addressEmpty } from "../../src/address/empty-label.js";
import type { Text } from "../../src/text/index.js";
import addressDe from "../../messages/address.de.json" with { type: "json" };
import addressEn from "../../messages/address.en.json" with { type: "json" };
import searchDe from "../../messages/search.de.json" with { type: "json" };
import searchEn from "../../messages/search.en.json" with { type: "json" };

/** A reader that walks dotted keys into a message tree; a key it cannot find reads back as "?" plus the key. */
function textStub(words: Record<string, unknown>): Text {
  const walk = (parts: string[]): unknown => {
    let value: unknown = words;
    for (const part of parts) {
      if (typeof value !== "object" || value === null || !(part in value)) return undefined;
      value = (value as Record<string, unknown>)[part];
    }
    return value;
  };
  const reader = ((key: string) => {
    const found = walk(key.split("."));
    return typeof found === "string" ? found : `?${key}`;
  }) as Text;
  reader.rich = () => null;
  reader.has = (key: string) => walk(key.split(".")) !== undefined;
  return reader;
}

function model(side: "all" | "to", coverage: "senders-only" | "complete", importing: boolean): AddressModel {
  return {
    side,
    query: "",
    address: "someone@example.test",
    archive: {
      coverage,
      archive: { state: "ready", items: [], total: 0, direction: "any", importing },
    },
  } as unknown as AddressModel;
}

const enAddress = textStub((addressEn as { address: Record<string, unknown> }).address);
const deAddress = textStub((addressDe as { address: Record<string, unknown> }).address);
const enSearch = textStub((searchEn as { search: Record<string, unknown> }).search);
const deSearch = textStub((searchDe as { search: Record<string, unknown> }).search);

it("says nothing matched while the archive is still importing, at both detail levels, in both languages", () => {
  for (const detailed of [true, false]) {
    expect(addressEmpty(model("all", "complete", true), enAddress, enSearch, detailed)).toBe(
      "Nothing matched",
    );
    expect(addressEmpty(model("all", "complete", true), deAddress, deSearch, detailed)).toBe(
      "Nichts gefunden",
    );
  }
});

it("still says nothing with them once the import is finished", () => {
  expect(addressEmpty(model("all", "complete", false), enAddress, enSearch, false)).toBe("Nothing with them");
  expect(addressEmpty(model("all", "complete", false), deAddress, deSearch, false)).toBe("Nichts mit ihnen");
});

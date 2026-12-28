/** An unavailable archive means only device mail was searched, so the empty column must say that, not "nothing to them". */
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

function model(
  archive: { state: "unavailable" } | { state: "ready"; items: []; total: number },
): AddressModel {
  return {
    side: "to",
    query: "",
    address: "someone@example.test",
    archive: { coverage: "complete", archive },
  } as unknown as AddressModel;
}

const enAddress = textStub((addressEn as { address: Record<string, unknown> }).address);
const deAddress = textStub((addressDe as { address: Record<string, unknown> }).address);
const enSearch = textStub((searchEn as { search: Record<string, unknown> }).search);
const deSearch = textStub((searchDe as { search: Record<string, unknown> }).search);

it("says the device-only scope when the archive is unavailable, at both detail levels, in both languages", () => {
  for (const detailed of [true, false]) {
    expect(addressEmpty(model({ state: "unavailable" }), enAddress, enSearch, detailed)).toBe(
      "No match was found in the mail on this device.",
    );
    expect(addressEmpty(model({ state: "unavailable" }), deAddress, deSearch, detailed)).toBe(
      "In den Mails auf diesem Gerät wurde kein Treffer gefunden.",
    );
  }
});

it("still says nothing to them when the archive answered and holds nothing", () => {
  expect(addressEmpty(model({ state: "ready", items: [], total: 0 }), enAddress, enSearch, false)).toBe(
    "Nothing to them",
  );
});

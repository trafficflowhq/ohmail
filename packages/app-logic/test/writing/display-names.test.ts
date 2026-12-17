import { expect, it } from "vitest";
import { parseRecipients } from "../../src/writing/compose.js";
import { formatRecipientChips } from "../../src/writing/compose-from.js";
import { initialsOf, sentAvatarOf } from "../../src/text/format.js";

const address = "x@example.com";

it.each([
  ["'Anna Beispiel'", "Anna Beispiel", "A"],
  ['"‘Jörg Muster’"', "Jörg Muster", "J"],
  ["“  O’Neil  ”", "O’Neil", "O"],
])("reads a quoted chip %s", (raw, name, letter) => {
  const who = parseRecipients(`${raw} <${address}>`).addresses[0]!;
  expect(who.name).toBe(name);
  expect(initialsOf(who.name!)).toBe(letter);
});

it("reopens a stored recipient without the wrapping quotes", () => {
  expect(formatRecipientChips([{ name: " 'Ana' ", address }])).toBe(`Ana <${address}>, `);
  expect(parseRecipients(`‘Ana' <${address}>`).addresses[0]?.name).toBe("‘Ana'");
});

it("uses a letter or number even after punctuation", () => {
  expect(initialsOf("…𐐀")).toBe("𐐀");
  expect(initialsOf("!٢")).toBe("٢");
});

it("uses the address for a punctuation-only recipient", () => {
  expect(sentAvatarOf({ name: "...", address, extra: 0 }).avatarInitial).toBe("X");
});

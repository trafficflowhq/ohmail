import { expect, it } from "vitest";
import { avatarLetter as coreLetter } from "../packages/core/src/mailbox-address.js";
import { avatarLetter as uiLetter } from "../packages/ui/src/base/Primitives/Avatar.js";

// Both functions, one table: an accented first letter keeps its accent whichever spelling it arrives in.
const table: [name: string, expected: string][] = [
  ["E\u0301va", "É"],
  ["Éva", "É"],
  ["A\u0308nne", "Ä"],
  ["…𐐀", "𐐀"],
];

it.each(table)("keeps the first letter and its marks with the name %s", (name, expected) => {
  expect(coreLetter(name, "")).toBe(expected);
  expect(uiLetter(name, "")).toBe(expected);
});
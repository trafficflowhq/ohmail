import { expect, it } from "vitest";
import { parseStoredAddressHeaders, normalizeMime } from "../src/mime.js";
import { ingestDisplayName } from "../src/adapters/imap.js";

const line = "'Anna Beispiel' <x@example.com>";

it("reads the stored header without surrounding apostrophes", async () => {
  expect((await normalizeMime(`From: ${line}\r\n\r\nHello`)).from.name).toBe("Anna Beispiel");
  expect((await parseStoredAddressHeaders({ from: [line] })).from?.name).toBe("Anna Beispiel");
});

it("cleans the envelope before limiting the display name", () => {
  expect(ingestDisplayName("  ‘Jörg Muster’ ")).toBe("Jörg Muster");
});

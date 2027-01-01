import { describe, expect, it } from "vitest";
import { matchAddresses, type AddressBookEntry } from "@ohmail/client-engine";
import { onePersonMeant, peopleFor, sharesName } from "../../src/search/people.js";

const entry = (address: string, name: string): AddressBookEntry => ({
  address,
  name,
  count: 4,
  lastAt: 0,
  evidence: "they_wrote",
});
const tanja = entry("tg@example.org", "Tanja Groß");
const books = entry("kb@example.org", "Buchhandlung Straße");
const book = [tanja, books];

describe("a name with a sharp s is the same name spelled with ss", () => {
  it.each([
    ["gross", tanja],
    ["GROẞ", tanja],
    ["strasse", books],
    ["straß", books],
  ])("%s finds its person in the search as in the address field", (typed, meant) => {
    expect(peopleFor(typed, book)).toEqual([meant]);
    expect(matchAddresses(book, typed)).toEqual([meant]);
    expect(onePersonMeant(typed, book)).toBe(meant);
  });

  it("two people of the one name are told apart by their address", () => {
    const other = entry("tanja@example.com", "Tanja Gross");
    expect(onePersonMeant("tanja gross", book)).toBe(tanja);
    expect(sharesName(tanja, [tanja, other])).toBe(true);
    expect(onePersonMeant("tanja gross", [tanja, other])).toBeNull();
  });

  it("a domain with a sharp s is not the one with ss", () => {
    const sharp = entry("info@xn--strae-oqa.example", "Atelier");
    const plain = entry("info@strasse.example", "Werkstatt");
    expect(onePersonMeant("info@strasse.example", [sharp, plain])).toBe(plain);
    expect(onePersonMeant("info@strasse.example", [sharp])).toBeNull();
    expect(onePersonMeant("info@straße.example", [plain, sharp])).toBe(sharp);
  });
});

import { describe, expect, it } from "vitest";
import type { AddressBookEntry } from "@ohmail/client-engine";
import { onePersonMeant, peopleFor } from "../../src/search/people.js";
import { nameSearchKey } from "../../src/text/name-search-key.js";

/** A name is found as a keyboard spells it. The addresses hold none of the names, so only the name can answer. */
const person = (name: string, address: string): AddressBookEntry => ({
  name,
  address,
  count: 1,
  lastAt: 0,
  evidence: "they_wrote",
});
const curled = person("Sean O\u2019Brien", "sean@one.example");
const ikbal = person("\u0130kbal Y\u0131lmaz", "post@two.example");
const anna = person("Anna Beispiel", "ab@three.example");
const doctor = person("Dr. Meier", "praxis@four.example");
const drake = person("Drake Huber", "dh@five.example");
const book = [curled, ikbal, anna, doctor, drake];

describe("a name as the keyboard spells it", () => {
  it.each([
    ["o'brien", curled],
    ["O\u2019Brien", curled],
    ["ikbal", ikbal],
    ["IKBAL", ikbal],
    ["\u0130kbal", ikbal],
    ["I\u0307kbal", ikbal],
  ])("%s means its person", (typed, meant) => {
    expect(onePersonMeant(typed, book)).toBe(meant);
    expect(peopleFor(typed, book)).toEqual([meant]);
    expect(nameSearchKey(meant.name)).toContain(nameSearchKey(typed));
  });

  it("two people whose names differ in the apostrophe alone are two of one name", () => {
    const straight = person("Sean O'Brien", "other@six.example");
    expect(onePersonMeant("O'Brien", [curled, straight])).toBeNull();
    expect(peopleFor("O'Brien", [curled, straight])).toHaveLength(2);
  });
});

describe("a comma or a full stop behind the text", () => {
  it.each(["anna,", "anna.", "anna;", "ab@three.example,", "ab@three.example."])(
    "%s means the person without it",
    (typed) => {
      expect(onePersonMeant(typed, book)).toBe(anna);
      expect(peopleFor(typed, book)).toEqual([anna]);
    },
  );

  it("a mark that belongs to the name is kept", () => {
    expect(onePersonMeant("dr.", book)).toBe(doctor);
    expect(peopleFor("dr", book)).toHaveLength(2);
  });

  it("a mark alone means nobody", () => {
    expect(peopleFor(",", book)).toEqual([]);
    expect(onePersonMeant("...", book)).toBeNull();
  });
});

it("keeps the longest punctuation spelling that means a person", () => {
  const inc = person("Inc.", "one@example.invalid");
  const other = person("Incognito", "two@example.invalid");
  const jr = person("Jr,", "three@example.invalid");
  const otherJr = person("Jrson", "four@example.invalid");
  const names = [inc, other, jr, otherJr];
  expect(peopleFor("Inc.", names)).toEqual([inc]);
  expect(peopleFor("Jr,", names)).toEqual([jr]);
  expect(onePersonMeant("Inc.,", names)).toBe(inc);
  expect(onePersonMeant("Jr,;", names)).toBe(jr);
});

it("counts the loose dot as part of a letter when deciding whether to look inside a name", () => {
  const long = person("Maxbike", "other@example.invalid");
  for (const query of ["ik", "İk", "i\u0307k"]) {
    expect(peopleFor(query, [long, ikbal]), query).toEqual([ikbal]);
  }
});

it("folds display-name spelling both ways and keeps dotless ı distinct", () => {
  const plain = person("Ikbal O'Brien", "one@example.invalid");
  const dotted = person("i\u0307kbal O’Brien", "two@example.invalid");
  for (const [name, query] of [
    [plain, "İkbal O’Brien"],
    [dotted, "Ikbal O'Brien"],
  ] as const) {
    expect(peopleFor(query, [name])).toEqual([name]);
    expect(nameSearchKey(query)).toBe(nameSearchKey(name.name));
    expect(peopleFor("ıkbal", [name])).toEqual([]);
  }
});

it("keeps readable addresses distinct even when their names would fold together", () => {
  const sender = person("Other", "person@xn--nxasmm1c.example");
  expect(onePersonMeant("person@βόλος.example", [sender])).toBe(sender);
  expect(onePersonMeant("person@βόλοσ.example", [sender])).toBeNull();
});

it("accepts a decomposed internationalized domain while preserving the mailbox spelling", () => {
  const sender = person("Bookshop", "café@xn--bcher-kva.example");
  expect(onePersonMeant("café@bu\u0308cher.example", [sender])).toBe(sender);
  expect(onePersonMeant("cafe\u0301@bücher.example", [sender])).toBeNull();
});

it("does not apply a person filter when only a folded address-shaped name matches", () => {
  const address = "i\u0307kbal@example.invalid";
  const dotted = person(address, address);
  expect(peopleFor("ikbal@example.invalid", [dotted])).toEqual([]);
  expect(onePersonMeant("ikbal@example.invalid", [dotted])).toBeNull();
  expect(onePersonMeant(address, [dotted])).toBe(dotted);
});

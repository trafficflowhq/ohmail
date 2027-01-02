import type { EngineMessage } from "@ohmail/wire";
import { describe, expect, it } from "vitest";
import { matchAddresses, type AddressBookEntry } from "../src/address-book.js";
import { SearchIndex } from "../src/search.js";

/** The small letter of a dotted capital I is an i and a loose dot; the letter's word must not end behind that i. */
const letter = (id: string, subject: string, name: string): EngineMessage =>
  ({
    accountId: "acct", mailboxId: "mb", threadId: null, messageIdHeader: null, to: [], cc: [], folder: "ohmail/News",
    unread: false, hasAttachments: false, attachmentCount: 0, triage: null, labels: [], remoteContent: "none", snippet: "",
    sensitivity: { sensitive: false, category: null, no_ai: false, no_forward: false, no_kb: false, priority: false },
    updatedAt: "2026-09-08T12:00:00.000Z", date: "2026-09-01T09:00:00.000Z",
    id, subject, from: { name, address: "post@mail.test" },
  }) as EngineMessage;

describe("a word with a dotted capital I", () => {
  const index = new SearchIndex();
  index.add(letter("subject", "Ankunft in \u0130stanbul", "Ben"));
  index.add(letter("sender", "Rechnung", "\u0130kbal Y\u0131lmaz"));
  index.add(letter("other", "Rechnung", "Ibrahim"));
  const ids = (query: string) => index.search(query).items.map((hit) => hit.message.id);

  it("is found with the plain letter, with its own, and in the middle of a phrase", () => {
    for (const typed of ["istanbul", "Istanbul", "\u0130stanbul", "I\u0307stanbul", "in istanbul"]) expect(ids(typed), typed).toEqual(["subject"]);
    for (const typed of ["ikbal", "\u0130KBAL"]) expect(ids(typed), typed).toEqual(["sender"]);
  });

  it("is left out behind a minus", () => {
    expect(ids("rechnung -ikbal")).toEqual(["other"]);
    expect(ids("rechnung -\u0130kbal")).toEqual(["other"]);
  });
});

describe("the offers of a recipient field", () => {
  const person = (name: string, address: string): AddressBookEntry => ({ name, address, count: 1, lastAt: 0, evidence: "they_wrote" });
  const curled = person("Sean O\u2019Brien", "sean@one.example");
  const ikbal = person("\u0130kbal Y\u0131lmaz", "post@two.example");

  it("hold a name whichever apostrophe and whichever capital I it is written with", () => {
    for (const phrase of [false, true]) {
      expect(matchAddresses([curled, ikbal], "o'brien", 6, phrase)).toEqual([curled]);
      expect(matchAddresses([{ ...curled, name: "Sean O'Brien" }], "O\u2019Br", 6, phrase)).toHaveLength(1);
      expect(matchAddresses([curled, ikbal], "ikbal", 6, phrase)).toEqual([ikbal]);
    }
  });
});

it("keeps explicit address text distinct from the name spelling fold", () => {
  const index = new SearchIndex();
  const message = letter("dotted", "Rechnung", "A Person");
  const address = "i\u0307kbal@example.invalid";
  index.add({ ...message, from: { ...message.from, address } });
  expect(index.messagesWith("ikbal@example.invalid").items).toEqual([]);
  expect(index.messagesWith(address).items.map((h) => h.message.id)).toEqual(["dotted"]);
  expect(index.search("ikbal@example.invalid").items).toEqual([]);
  expect(index.search(address).items.map((h) => h.message.id)).toEqual(["dotted"]);
  expect(index.search("rechnung -ikbal@example.invalid").items.map((h) => h.message.id)).toEqual(["dotted"]);
  expect(index.search(`rechnung -${address}`).items).toEqual([]);
});

it("keeps typed recipient addresses in their own spelling", () => {
  const dotted = {
    name: "İkbal", address: "i\u0307kbal@example.invalid", count: 1, lastAt: 0, evidence: "they_wrote" as const,
  };
  const plain = { ...dotted, address: "ikbal@example.invalid" };
  for (const phrase of [false, true]) {
    expect(matchAddresses([dotted, plain], dotted.address, 6, phrase)).toEqual([dotted]);
    expect(matchAddresses([dotted, plain], plain.address, 6, phrase)).toEqual([plain]);
  }
});

it("does not offer a different address through its display-name spelling", () => {
  const address = "i\u0307kbal@example.invalid";
  const person: AddressBookEntry = { address, name: address, count: 1, lastAt: 0, evidence: "they_wrote" };
  for (const phrase of [false, true]) {
    expect(matchAddresses([person], "ikbal@example.invalid", 6, phrase)).toEqual([]);
    expect(matchAddresses([person], address, 6, phrase)).toEqual([person]);
  }
});

it("finds either spelling of a domain in a subject and keeps mailbox spellings apart", () => {
  const index = new SearchIndex();
  index.add(letter("composed", "café@bücher.example", "A Person"));
  index.add(letter("decomposed", "café@bu\u0308cher.example", "A Person"));
  index.add(letter("different", "cafe\u0301@bücher.example", "A Person"));

  for (const domain of ["bücher.example", "bu\u0308cher.example"]) {
    const hits = index.search(`café@${domain}`).items;
    expect(hits.map((hit) => hit.message.id).sort()).toEqual(["composed", "decomposed"]);
  }
});

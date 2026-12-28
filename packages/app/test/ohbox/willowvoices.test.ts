import { describe, expect, it, vi } from "vitest";
import type { EngineMessage } from "@ohmail/wire";
import { peopleOf } from "../../src/ohbox/row-words.js";

/* A row names people through the shared formatter; these cases exercise it through peopleOf. */
const letter = (name: string | null, address: string): EngineMessage =>
  ({ from: { name, address } }) as unknown as EngineMessage;
const nameOf = (m: EngineMessage) => m.from.name ?? m.from.address;
const withoutListFormat = () =>
  vi.stubGlobal("Intl", Object.create(Intl, { ListFormat: { value: undefined } }));

const threeSpeakers = () => [
  { letter: letter("Ada", "ada@example.com"), you: false },
  { letter: letter("Ben", "ben@example.com"), you: false },
  { letter: letter(null, "me@example.com"), you: true },
];

describe("the row's people where the host has no Intl.ListFormat", () => {
  it("names a single correspondent from the list, with no joined names", () => {
    withoutListFormat();
    try {
      const said = peopleOf([{ letter: letter("Ada", "ada@example.com"), you: false }], nameOf, "du", "de");
      expect(said.names).toBeNull();
      expect(said.count).toBe(1);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("joins three speakers with a comma and a plain join, and counts the rest", () => {
    withoutListFormat();
    try {
      const said = peopleOf(threeSpeakers(), nameOf, "du", "de");
      expect(said.names).toBe("Ada, Ben, du");
      expect(said.count).toBe(3);
      expect(said.more).toBe(2);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe("the row's people where the host has Intl.ListFormat", () => {
  it("joins three speakers in English as the host joins them, with you", () => {
    try {
      const said = peopleOf(threeSpeakers(), nameOf, "you", "en");
      expect(said.names).toBe("Ada, Ben and you");
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

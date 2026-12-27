import { describe, expect, it } from "vitest";
import type { EngineMessage } from "@ohmail/wire";
import { conversationPeople, readerName } from "../../src/reader/conversation-people.js";

/**
 * A REPLY THAT USES THE ADDRESS AS ITS NAME MUST NOT DISPLACE THE HEARD NAME. A mailer that writes the
 * address into the name field says nothing new, so the conversation keeps "Oak" and the stored address
 * stays untouched; alone, such a letter is named by its readable domain.
 */
const ADDRESS = "oak@xn--bcher-kva.test";
const READABLE = "oak@bücher.test";

const letter = (name: string): EngineMessage =>
  ({ from: { name, address: ADDRESS } }) as unknown as EngineMessage;

describe("a remembered correspondent survives a reply that repeats its address as the name", () => {
  it("keeps Oak through replies that use the address as the name, raw and quoted", () => {
    let letters: EngineMessage[] = [letter("Oak")];
    expect(conversationPeople(letters, [])).toEqual([{ name: "Oak", address: ADDRESS }]);

    letters = [...letters, letter(ADDRESS)];
    expect(conversationPeople(letters, [])).toEqual([{ name: "Oak", address: ADDRESS }]);

    letters = [...letters, letter(`"${ADDRESS}"`)];
    expect(conversationPeople(letters, [])).toEqual([{ name: "Oak", address: ADDRESS }]);
  });

  it("reads the repeated-address letter alone by its readable domain", () => {
    const m = letter(ADDRESS);
    expect(readerName(m.from)).toBe(READABLE);
    expect(conversationPeople([m], []).map((p) => p.name)).toEqual([READABLE]);
  });

  it("still lets a later real name replace the heard one", () => {
    const people = conversationPeople([letter("Oak"), letter(" Oak Team ")], []);
    expect(people.map((p) => p.name)).toEqual(["Oak Team"]);
  });

  it("keeps another address used as a display name exactly as written", () => {
    const people = conversationPeople([letter("Oak"), letter("other@xn--bcher-kva.test")], []);
    expect(people.map((p) => p.name)).toEqual(["other@xn--bcher-kva.test"]);
    expect(people[0]?.address).toBe(ADDRESS);
  });
});

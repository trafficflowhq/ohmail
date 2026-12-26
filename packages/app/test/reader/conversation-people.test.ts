import { describe, expect, it } from "vitest";
import type { EngineMessage } from "@ohmail/wire";
import { conversationPeople } from "../../src/reader/conversation-people.js";

/**
 * THE HEADER NAMES EACH CORRESPONDENT ONCE. Two spellings of one address are one person, and the account's own
 * address is not among the people, even padded with spaces.
 */
const letter = (name: string, address: string): EngineMessage =>
  ({ from: { name, address } }) as unknown as EngineMessage;

describe("conversationPeople", () => {
  it("counts each correspondent once, own address out, last name and first address kept", () => {
    const messages = [
      letter("Oak", "oak@example.test"),
      letter("Bee", "bee@example.test"),
      letter("OAK", "oak@example.test"),
      letter("Me", " Me@example.test "),
    ];
    const people = conversationPeople(messages, ["me@example.test"]);
    expect(people.map((p) => p.name)).toEqual(["OAK", "Bee"]);
    expect(people[0]?.address).toBe("oak@example.test");
  });

  it("keeps two addresses with the same name as two entries, in input order", () => {
    const messages = [letter("Twin", "twin-one@example.test"), letter("Twin", "twin-two@example.test")];
    const people = conversationPeople(messages, []);
    expect(people.map((p) => p.address)).toEqual(["twin-one@example.test", "twin-two@example.test"]);
    expect(people.every((p) => p.name === "Twin")).toBe(true);
  });
});

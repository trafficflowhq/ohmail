import { describe, expect, it } from "vitest";
import type { EngineMessage } from "@ohmail/wire";
import { conversationPeople } from "../../src/reader/conversation-people.js";

/**
 * A REPLY WITH NO NAME KEEPS THE NAME ALREADY HEARD. A later blank name must not replace the one before it, and
 * an address fallback must never become a remembered name.
 */
const letter = (name: string, address: string): EngineMessage =>
  ({ from: { name, address } }) as unknown as EngineMessage;

describe("conversationPeople keeps a name across a nameless reply", () => {
  it("keeps the heard name when a later letter leaves the display name blank", () => {
    const messages = [
      letter("Oak", "oak@example.test"),
      letter("Bee", "bee@example.test"),
      letter("   ", " OAK@EXAMPLE.test "),
    ];
    const people = conversationPeople(messages, []);
    expect(people.map((p) => p.name)).toEqual(["Oak", "Bee"]);
    expect(people[0]?.address).toBe(" OAK@EXAMPLE.test ");
  });

  it("replaces the name with a later nonblank one, falls back to the address, and keeps own out", () => {
    const messages = [
      letter("Oak", "oak@example.test"),
      letter("Quiet", "quiet@example.test"),
      letter(" Me ", " me@example.test "),
      letter(" Oak Team ", "oak@example.test"),
    ];
    const people = conversationPeople(messages, ["me@example.test"]);
    expect(people.map((p) => p.name)).toEqual(["Oak Team", "Quiet"]);
    expect(people[1]?.address).toBe("quiet@example.test");
  });
});

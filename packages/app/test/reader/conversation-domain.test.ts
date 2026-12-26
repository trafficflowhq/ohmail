import { describe, expect, it } from "vitest";
import type { EngineMessage } from "@ohmail/wire";
import { conversationPeople, nameOf } from "../../src/reader/conversation-people.js";

/**
 * A NAMELESS SENDER IS NAMED BY THE READABLE DOMAIN. The fallback address shows `xn--bcher-kva.test` decoded, exactly
 * as the head does, while the stored address itself stays untouched for identity and detail.
 */
const letter = (name: string | null, address: string): EngineMessage =>
  ({ from: { name, address } }) as unknown as EngineMessage;

describe("conversation voices show the decoded domain as fallback", () => {
  it("falls back to the decoded domain, keeping the raw address", () => {
    const message = letter("   ", "oak@xn--bcher-kva.test");
    expect(nameOf(message)).toBe("oak@bücher.test");
    const people = conversationPeople([message], []);
    expect(people.map((p) => p.name)).toEqual(["oak@bücher.test"]);
    expect(people[0]?.address).toBe("oak@xn--bcher-kva.test");
  });

  it("keeps the heard name when a later letter leaves the display name blank", () => {
    const messages = [letter(" Oak Team ", "oak@xn--bcher-kva.test"), letter("", "oak@xn--bcher-kva.test")];
    const people = conversationPeople(messages, []);
    expect(people.map((p) => p.name)).toEqual(["Oak Team"]);
    expect(nameOf(messages[0]!)).toBe("Oak Team");
  });
});

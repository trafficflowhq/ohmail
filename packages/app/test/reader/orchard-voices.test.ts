import { describe, expect, it } from "vitest";
import type { EngineMessage } from "@ohmail/wire";
import { conversationPeople } from "../../src/reader/conversation-people.js";

/**
 * TWO SPELLINGS OF ONE DOMAIN ARE ONE CORRESPONDENT: the punycode and the written-out host name the same voice,
 * so the heading counts each voice once, keeping the newest bytes and the newest name.
 */
const p = "xn--bcher-kva.test";
const u = "bücher.test";
const addr = (local: string, domain: string): string => [local, domain].join("@");

const letter = (name: string, address: string): EngineMessage =>
  ({ from: { name, address } }) as unknown as EngineMessage;

describe("conversationPeople counts each correspondent once across two domain spellings", () => {
  it("merges the same local part across the punycode and written-out host", () => {
    const messages = [
      letter("Oak", addr("oak", p)),
      letter("Bee", addr("bee", u)),
      letter("Elm", addr("oak", u)),
      letter("Self", addr("me", u)),
    ];
    const people = conversationPeople(messages, [addr("me", p)]);
    expect(people).toEqual([
      { name: "Elm", address: addr("oak", u) },
      { name: "Bee", address: addr("bee", u) },
    ]);
  });

  for (const domain of [p, u]) {
    it(`keeps separate voices on the ${domain === p ? "punycode" : "written-out"} domain unchanged`, () => {
      const messages = [
        letter("Oak", addr("oak", domain)),
        letter("Bee", addr("bee", domain)),
        letter("   ", addr("oak", domain)),
      ];
      const people = conversationPeople(messages, []);
      expect(people).toEqual([
        { name: "Oak", address: addr("oak", domain) },
        { name: "Bee", address: addr("bee", domain) },
      ]);
    });
  }
});

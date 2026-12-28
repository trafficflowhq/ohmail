import { describe, expect, it } from "vitest";
import type { EngineMessage } from "@ohmail/wire";
import { conversationPeople } from "../../src/reader/conversation-people.js";

/**
 * A REPLY THAT REPEATS THE SAME ADDRESS IN ANOTHER SPELLING MUST NOT DISPLACE THE HEARD NAME.
 * The stored address is identical in every letter below; only the name field resells it, in the
 * readable domain or the encoded one, in either case. The decoded comparison in correspondentName
 * sees both spellings as the address itself, so the conversation keeps "Oak".
 */
const ADDRESS = "oak@xn--bcher-kva.test";

const letter = (name: string): EngineMessage =>
  ({ from: { name, address: ADDRESS } }) as unknown as EngineMessage;

describe("a repeated address in another spelling keeps the remembered name", () => {
  it("keeps Oak against the name written in the readable domain", () => {
    const letters = [letter("Oak"), letter("oak@bücher.test")];
    expect(conversationPeople(letters, [])).toEqual([{ name: "Oak", address: ADDRESS }]);
  });

  it("keeps Oak against the name written in the encoded domain and capital letters", () => {
    const letters = [letter("Oak"), letter("OAK@XN--BCHER-KVA.TEST")];
    expect(conversationPeople(letters, [])).toEqual([{ name: "Oak", address: ADDRESS }]);
  });

  it("lets a later name at another address replace the heard one verbatim", () => {
    const letters = [letter("Oak"), letter("team@bücher.test")];
    expect(conversationPeople(letters, [])).toEqual([{ name: "team@bücher.test", address: ADDRESS }]);
  });
});

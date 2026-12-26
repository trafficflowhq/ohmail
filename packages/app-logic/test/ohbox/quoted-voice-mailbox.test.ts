/** A nameless sender written as a quoted mailbox keeps the whole address in the row, not its first word. */
import type { EngineMessage } from "@ohmail/wire";
import { describe, expect, test } from "vitest";
import { whoOf } from "../../src/ohbox/people.js";

/** One inbound letter with a from header; only the fields whoOf's callbacks read are filled. */
function letter(name: string, address: string): EngineMessage {
  return {
    id: address,
    from: { name, address },
  } as unknown as EngineMessage;
}

const nameOf = (m: EngineMessage): string => m.from.name || m.from.address;
const noAddress = (): undefined => undefined;

describe("whoOf with a quoted sender address", () => {
  test("a nameless quoted mailbox stays whole beside an ordinary first name", () => {
    const who = whoOf(
      [letter("", '"Blue Team"@example.org'), letter("Pine North", "pine@ex.example")],
      nameOf,
      noAddress,
      null,
    );
    expect(who.who).toBe('"Blue Team"@example.org, Pine');
    expect(who.byline[0]!.text).toBe('"Blue Team"@example.org');
  });

  test("ordinary names still shorten to their first word", () => {
    const who = whoOf(
      [letter("Blue Team", "blue@ex.example"), letter("Pine North", "pine@ex.example")],
      nameOf,
      noAddress,
      null,
    );
    expect(who.who).toBe("Blue, Pine");
  });
});

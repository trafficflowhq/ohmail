/** Two voices of one first name keep their whole names in a grouped row, folded accent encodings included. */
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

describe("whoOf with two voices of one first name", () => {
  test("both keep their whole name while a third voice shortens", () => {
    const who = whoOf(
      [
        letter("Anna Berg", "anna.berg@ex.example"),
        letter("Anna Roth", "anna.roth@ex.example"),
        letter("Jo Lee", "jo@ex.example"),
      ],
      nameOf,
      noAddress,
      null,
    );
    expect(who.who).toBe("Anna Berg, Anna Roth, Jo");
    expect(who.byline.map((b) => b.text)).toEqual(["Anna Berg", "Anna Roth", "Jo"]);
    expect(who.names).toBe("Anna Berg, Anna Roth, Jo Lee");
  });

  test("one spelling under two accent encodings still counts together and stays as written", () => {
    const who = whoOf(
      [letter("René Blanc", "blanc@ex.example"), letter("Rene\u0301 West", "west@ex.example")],
      nameOf,
      noAddress,
      null,
    );
    expect(who.who).toBe("René Blanc, Rene\u0301 West");
    expect(who.byline.map((b) => b.text)).toEqual(["René Blanc", "Rene\u0301 West"]);
  });

  test("an unshared first name still shortens", () => {
    const who = whoOf(
      [letter("Anna Berg", "anna@ex.example"), letter("Jo Lee", "jo@ex.example")],
      nameOf,
      noAddress,
      null,
    );
    expect(who.who).toBe("Anna, Jo");
  });
});

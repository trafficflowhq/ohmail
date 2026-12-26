/**
 * STEPPING PAST A ROUTED SENDER: padding and case around the address make no second sender, so the walk past the
 * routed letter stops on the next different correspondent, or nowhere.
 */
import { describe, expect, it } from "vitest";
import type { EngineMessage } from "@ohmail/wire";
import { senderKey } from "@ohmail/client-engine";
import { nextOtherSender } from "../../src/reading/list-meeting.js";

const letter = (id: string, address: string): EngineMessage =>
  ({
    id,
    from: { name: "", address },
  }) as EngineMessage;

describe("nextOtherSender", () => {
  it("treats padded and cased spellings as one sender, and stops on the different one", () => {
    const x = ["Desk", "sample.invalid"].join("@");
    const y = ["Else", "sample.invalid"].join("@");
    const rows = [letter("a", x), letter("b", ` ${x.toLowerCase()} `), letter("c", y)];
    const next = nextOtherSender(rows, 0, x);
    expect(next?.id).toBe("c");
  });

  it("returns null when every following row is the same sender spelled differently", () => {
    const x = ["Desk", "sample.invalid"].join("@");
    const rows = [letter("a", ` ${x} `), letter("b", x)];
    expect(nextOtherSender(rows, 0, ` ${x} `)).toBeNull();
  });

  it("starts at the first row and never wraps", () => {
    const x = ["Desk", "sample.invalid"].join("@");
    const y = ["Else", "sample.invalid"].join("@");
    const rows = [letter("a", y), letter("b", x)];
    const next = nextOtherSender(rows, -1, x);
    expect(next?.id).toBe("a");
  });

  it("leaves the stored address strings untouched", () => {
    const x = ["Desk", "sample.invalid"].join("@");
    const padded = ` ${x} `;
    const rows = [letter("a", padded), letter("b", x)];
    nextOtherSender(rows, 0, padded);
    expect(senderKey(padded)).toBe(senderKey(x));
    expect(rows[0]?.from.address).toBe(padded);
    expect(rows[1]?.from.address).toBe(x);
  });
});

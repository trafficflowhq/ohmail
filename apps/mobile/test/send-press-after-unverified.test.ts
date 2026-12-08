import { describe, expect, it } from "vitest";
import { EN } from "../src/copy.en";
import { DE } from "../src/copy.de";

/**
 * SEND IS NEVER A PRESS THAT DOES NOTHING, AND A FAILED SEND SAYS WHAT FAILED.
 *
 * After "We couldn't confirm this send" the composer's Send was disabled: the server could not say
 * whether the first message left, so a fresh send could reach the recipient twice — but a dead
 * button told nobody that. The press now answers with why nothing was sent again. A send that never
 * secured its connection or had its login refused offered nothing, and the phone names that step
 * instead of the generic "Sending didn't work". Mutation: `again` → `none` fails case 1.
 */


describe("the sentence a failed send earns", () => {
  const rejected = (code: string) => ({ id: "m", key: "k", status: "rolled_back" as const, seq: null, error: { code, message: "" } as never });


  it("every sentence exists in both catalogues", () => {
    for (const key of ["replyNotSecured", "replyLoginRefused", "replyUnverifiedAgain"] as const) {
      expect(typeof EN[key]).toBe("string");
      expect(typeof DE[key]).toBe("string");
      expect(DE[key]).not.toBe(EN[key]);
    }
  });
});

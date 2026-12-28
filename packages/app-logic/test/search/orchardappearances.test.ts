/** Contacts stay in Search when a header leaves spaces around the address, in any case. */
import { describe, expect, it } from "vitest";
import type { AddressBookEntry } from "@ohmail/client-engine";
import { restingPeople } from "../../src/search/people.js";

type RestMessage = Parameters<typeof restingPeople>[1][number];

const lea: AddressBookEntry = {
  address: "lea@example.invalid",
  name: "Lea",
  count: 1,
  lastAt: 0,
  evidence: "they_wrote" as const,
};
const tom: AddressBookEntry = {
  address: "tom@example.invalid",
  name: "Tom",
  count: 1,
  lastAt: 0,
  evidence: "they_wrote" as const,
};

const message = (from: string, to: string, cc: string): RestMessage =>
  ({
    from: { address: from, name: null },
    to: [{ address: to, name: null }],
    cc: [{ address: cc, name: null }],
  }) as unknown as RestMessage;

describe("resting people keep contacts when a header pads the address", () => {
  it("counts From and To/Cc through padded uppercase spellings", () => {
    const messages = [message(" LEA@EXAMPLE.INVALID ", " TOM@EXAMPLE.INVALID ", " TOM@EXAMPLE.INVALID ")];
    expect(restingPeople([lea, tom], messages)).toEqual([
      { person: lea, from: 1, to: 0 },
      { person: tom, from: 0, to: 1 },
    ]);
  });

  it("counts the same addresses without padding and keeps the same order", () => {
    const messages = [message("lea@example.invalid", "tom@example.invalid", "tom@example.invalid")];
    expect(restingPeople([lea, tom], messages)).toEqual([
      { person: lea, from: 1, to: 0 },
      { person: tom, from: 0, to: 1 },
    ]);
  });
});

import { describe, expect, it } from "vitest";
import type { FetchMessageObject } from "imapflow";
import { answerFor } from "../src/adapters/imap.js";

/**
 * WHICH FILL WINS WHEN ONE ANSWER CARRIES AN EMPTY SOURCE — a server may send the answer's
 * skeleton (no bytes yet) before the bytes themselves; the letter must survive. See {@link answerFor}.
 */

const QUERY = { uid: true, source: { start: 0, maxLength: 512 } };
const letter = Buffer.from("Subject: Trip\r\n\r\nTrain");
const row = (uid: number, seq: number, source: Buffer): FetchMessageObject =>
  ({ seq, uid, source }) as FetchMessageObject;

describe("answerFor — an empty source before the letter's bytes", () => {
  it("empty answer first: the later bytes are the answer, the empty input untouched", () => {
    const other = row(43, 8, Buffer.from("Subject: Other"));
    const empty = row(42, 7, Buffer.alloc(0));
    const full = row(42, 7, letter);
    const got = answerFor([other, empty, full], "42", QUERY, true);
    expect(got && Buffer.isBuffer(got.source) && got.source.equals(letter)).toBe(true);
    expect(empty.source).toEqual(Buffer.alloc(0));
  });

  it("bytes first, empty after: the bytes are still the answer", () => {
    const other = row(43, 8, Buffer.from("Subject: Other"));
    const empty = row(42, 7, Buffer.alloc(0));
    const full = row(42, 7, letter);
    const got = answerFor([other, full, empty], "42", QUERY, true);
    expect(got && Buffer.isBuffer(got.source) && got.source.equals(letter)).toBe(true);
  });

  it("two non-empty answers keep the first, even when the second is longer", () => {
    const short = row(42, 7, Buffer.from("Subject: Trip"));
    const longer = row(42, 7, Buffer.from("Subject: Trip\r\n\r\nTrain to Antwerp and back"));
    const got = answerFor([short, longer], "42", QUERY, true);
    expect(got && Buffer.isBuffer(got.source) && got.source.equals(short.source)).toBe(true);
  });
});
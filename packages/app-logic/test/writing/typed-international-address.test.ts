/**
 * An international address is typed the way every line shows it, and mailed the way the mail system carries it.
 */
import { describe, expect, it, vi } from "vitest";
import { composePlan, EMPTY_COMPOSE, isEmailAddress, parseRecipients } from "../../src/writing/compose.js";
import { joinRecipients, splitRecipients } from "../../src/writing/recipient-lines.js";
import { displayAddress, wireAddress } from "../../src/text/idn.js";

const WIRE = "post@xn--mller-kva.example";
const SHOWN = "post@müller.example";
const to = (line: string) =>
  composePlan({ ...EMPTY_COMPOSE, to: line, body: "The sketches are attached." }, "mailbox");

describe("an international domain typed as it is read", () => {
  it("is the person the shown address stands for, in every row", () => {
    expect(displayAddress(WIRE)).toBe(SHOWN);
    expect(to(SHOWN).mutation.to).toEqual([{ name: null, address: WIRE }]);
    const all = composePlan(
      { ...EMPTY_COMPOSE, to: "ben@kiln.example", cc: SHOWN, bcc: "Ada <ada@bücher.example>", body: "x" },
      "mailbox",
    );
    expect(all.mutation.cc).toEqual([{ name: null, address: WIRE }]);
    expect(all.mutation.bcc).toEqual([{ name: "Ada", address: "ada@xn--bcher-kva.example" }]);
  });

  it("is mailed once when both spellings stand in the row, and capitals or a combining mark are no second person", () => {
    for (const other of [WIRE, "post@Müller.example", "post@mu\u0308ller.example"]) {
      expect(parseRecipients(`${SHOWN}, ${other}`).addresses).toEqual([{ name: null, address: WIRE }]);
      expect(splitRecipients(`${SHOWN}, ${other}, `).chips).toEqual([WIRE]);
    }
  });

  it("reaches a country whose own name is international", () => {
    const parsed = parseRecipients("post@пример.рф");
    expect(parsed.invalid).toEqual([]);
    expect(displayAddress(parsed.addresses[0]!.address)).toBe("post@пример.рф");
    expect(isEmailAddress(parsed.addresses[0]!.address)).toBe(true);
  });

  it("still names what no address can be, as it was typed", () => {
    for (const typed of [
      "post@müller",
      "post@mü ller.example",
      "post@müller..example",
      "post@-müller.example",
      "post@müller.example/a",
      "post@müller.example:25",
      "post@müller%2eexample.example",
      "a@b@müller.example",
      "@müller.example",
      "post@müller。example",
      "post@\u202emüller.example",
      "post@１.２.３.４",
      // The platform would make another domain of these than the one that is read.
      "post@shop².example",
      "post@ｓhop.example",
      "post@ﬁrma.example",
      "post@mu\u00adüller.example",
      // An ending that no decoder reads.
      "post@host.xn--a",
    ]) {
      expect(parseRecipients(typed), typed).toEqual({ addresses: [], invalid: [typed] });
      expect(to(typed).mutation.to, typed).toEqual([]);
    }
  });

  it("is stored in its wire form once it is settled, and converted no more", () => {
    const settled = joinRecipients([SHOWN, "Ada Müller <ada@bücher.example>", "post@müller"], "");
    expect(settled).toBe(`${WIRE}, Ada Müller <ada@xn--bcher-kva.example>, post@müller, `);
    const conversions = vi.spyOn(globalThis, "URL");
    expect(splitRecipients(`${settled}x`).chips).toHaveLength(3);
    parseRecipients(settled);
    expect(conversions).not.toHaveBeenCalled();
    conversions.mockRestore();
  });

  it("keeps the typed text of an entry that is refused, and the spaces of one that is not", () => {
    const refused = ["a..b@müller.example", "Ada <post@müller.example"];
    for (const entry of refused) expect(splitRecipients(`${entry}, `).chips).toEqual([entry]);
    const spaced = splitRecipients("Ada < post@müller.example >, ").chips;
    expect(spaced).toEqual(["Ada < post@xn--mller-kva.example >"]);
    expect(parseRecipients(spaced[0]!).addresses).toEqual([{ name: "Ada", address: WIRE }]);
  });

  it("leaves an ordinary address as it was typed", () => {
    for (const typed of ["Ada@Kiln.example", "o'neil+tag@a-b.example", WIRE, "no address", ""])
      expect(wireAddress(typed)).toBe(typed);
  });
});

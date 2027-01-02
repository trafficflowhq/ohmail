/** @vitest-environment jsdom */
/**
 * Completing a person's full name keeps that person in view. The composer asked the shared matcher
 * without its phrase option, so a query with a space ("zoe s") matched nobody: finishing "Zoe Sand"
 * after "Zoe" made the intended person vanish from the offered list instead of narrowing it.
 */
import { describe, expect, it } from "vitest";
import type { OhmailEngine } from "@ohmail/client-engine";
import { writeBesideOf } from "../../src/writing/writing-of.js";

const RECEIVED_AT = "2026-11-10T09:00:00.000Z";

/** A received letter naming its sender; the address book derives senders from mirrored letters. */
function received(name: string, address: string) {
  return {
    kind: "message",
    folder: "INBOX",
    mailboxId: "mb",
    date: RECEIVED_AT,
    from: { name, address },
    to: [{ name: null, address: "me@atelier.example" }],
    cc: [],
    labels: [],
  };
}

function suggestFor(letters: readonly unknown[]) {
  const reader = {
    get: () => undefined,
    list: (type: string) => (type === "message" ? letters : []),
  };
  const engine = { read: () => reader, verbRead: () => reader } as unknown as OhmailEngine;
  return writeBesideOf(
    engine,
    "acc-full-name",
    {} as never,
    false,
    (b) => `${b} bytes`,
    () => true,
  ).suggest;
}

const TWO_ZOES = [received("Zoe Sand", "zoe.sand@example.org"), received("Zoe Falk", "zoe.falk@example.org")];

describe("a full name keeps the intended person in view", () => {
  it("the first name alone offers both, the narrower spelling narrows to one", () => {
    const suggest = suggestFor(TWO_ZOES);
    expect(
      suggest("zoe", [])
        .map((p) => p.address)
        .sort(),
    ).toEqual(["zoe.falk@example.org", "zoe.sand@example.org"]);
    expect(suggest("zoe s", []).map((p) => p.address)).toEqual(["zoe.sand@example.org"]);
    expect(suggest("zoe sand", []).map((p) => p.address)).toEqual(["zoe.sand@example.org"]);
  });

  it("surname, address prefix and word starts still match, and a mid-word fragment matches nothing", () => {
    const suggest = suggestFor(TWO_ZOES);
    expect(suggest("sand", []).map((p) => p.address)).toEqual(["zoe.sand@example.org"]);
    expect(suggest("zoe.falk@", []).map((p) => p.address)).toEqual(["zoe.falk@example.org"]);
    expect(suggest("oe sand", [])).toEqual([]);
    expect(suggest("oe", [])).toEqual([]);
  });

  it("matches a phrase at a word boundary in order, without changing the shorter offers", () => {
    const suggest = suggestFor([
      ...TWO_ZOES,
      received("Sand Zoe", "sand.zoe@example.org"),
      received("Zoe Nora Sand", "zoe.nora.sand@example.org"),
      received("Dr Zoe Sand", "dr.zoe.sand@example.org"),
    ]);
    expect(
      suggest("zoe", [])
        .map((p) => p.name)
        .sort(),
    ).toEqual(["Dr Zoe Sand", "Sand Zoe", "Zoe Falk", "Zoe Nora Sand", "Zoe Sand"]);
    expect(
      suggest("zoe sand", [])
        .map((p) => p.name)
        .sort(),
    ).toEqual(["Dr Zoe Sand", "Zoe Sand"]);
    expect(suggest("sand zoe", []).map((p) => p.name)).toEqual(["Sand Zoe"]);
  });

  it("keeps an existing address-prefix match when full-name matches fill the list", () => {
    const address = "zoe sand@example.org";
    const other = Array.from({ length: 7 }, (_, i) => received("Zoe Sand", `a${i}@example.org`));
    const suggest = suggestFor([...other, received("Mailing list", address)]);
    const offered = suggest("zoe sand", []).map((p) => p.address);
    expect(offered).toHaveLength(6);
    expect(offered[0]).toBe(address);
  });

  it("the chosen person drops from the offer, however the taken address is cased, and only the first six remain", () => {
    const others = ["Marsh", "Reeds", "Stone", "Lakes", "Pines", "Brooks", "Grove"].map((who) =>
      received(`Zoe ${who}`, `zoe.${who.toLowerCase()}@example.org`),
    );
    const suggest = suggestFor([...TWO_ZOES, ...others]);
    const taken = ["Zoe.Sand@Example.ORG"];
    // "zoe s" matches the sand and the stone spellings; the stone one is what remains once
    // the sand one is on a line, however that taken address is cased.
    expect(suggest("zoe s", taken).map((p) => p.address)).toEqual(["zoe.stone@example.org"]);

    const six = suggest("zoe", []);
    expect(six).toHaveLength(6);
    const lastShown = six[5]!;
    const after = suggest("zoe", [lastShown.address.toUpperCase()]);
    expect(after.map((p) => p.address)).not.toContain(lastShown.address);
    expect(after.map((p) => p.address)).toHaveLength(6);
    expect(after.map((p) => p.address).slice(0, 5)).toEqual(six.map((p) => p.address).slice(0, 5));
  });
});

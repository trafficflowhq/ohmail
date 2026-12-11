import { describe, it, expect } from "vitest";
import { normalizeMime } from "../src/mime.js";
import {
  prepareSignatures, verifyPreparedSignatures, type DkimKeyLookup, type PreparedSignature,
} from "../src/adapters/dkim.js";
import { edKey, fakeKeys, letter, nodemailerSign, rsaKey, testSign } from "./fixtures/dkim-signed.js";

/**
 * THE SIGNATURE IN TWO HALVES, for Needs action: read and checked at intake with no key lookup, looked up and
 * verified by the pass within its own allowance. Alignment is DMARC's relaxed rule read narrowly: the From's
 * own domain or its organizational domain, never a host between them or a suffix above.
 */
const NOW = new Date(Date.UTC(2026, 9, 22, 12));
const SHOP = rsaKey();
const SHOP_ED = edKey();
const OTHER = rsaKey();
const TABLE: Record<string, string> = {
  "s1._domainkey.paperbird.example": SHOP.record,
  "ed1._domainkey.paperbird.example": SHOP_ED.record,
  "s1._domainkey.mail.paperbird.example": SHOP.record,
  "s1._domainkey.example": OTHER.record,
};

async function prepared(raw: string): Promise<PreparedSignature[] | string> {
  const msg = await normalizeMime(Buffer.from(raw, "latin1"));
  return prepareSignatures(Buffer.from(raw, "latin1"), msg, NOW);
}

async function verdictOf(raw: string, keys: DkimKeyLookup = fakeKeys(TABLE)): Promise<string> {
  const p = await prepared(raw);
  if (typeof p === "string") return p;
  return (await verifyPreparedSignatures(p, { keys, now: NOW })).reason;
}

describe("a signature checked in two halves", () => {
  it("rsa-sha256 and ed25519-sha256 pass once their keys are looked up", async () => {
    expect(await verdictOf(await nodemailerSign(letter({ from: "Billing <billing@paperbird.example>" }), "paperbird.example", "s1", SHOP)))
      .toBe("pass");
    expect(await verdictOf(await testSign(letter({ from: "billing@paperbird.example" }), {
      domain: "paperbird.example", selector: "ed1", key: SHOP_ED,
    }))).toBe("pass");
  });

  it("intake keeps a few hundred bytes and looks nothing up", async () => {
    const keys = fakeKeys(TABLE);
    const raw = await nodemailerSign(letter({ from: "billing@paperbird.example" }), "paperbird.example", "s1", SHOP);
    const p = await prepared(raw);
    expect(Array.isArray(p)).toBe(true);
    expect(keys.calls).toEqual([]);
    expect(JSON.stringify(p).length).toBeLessThan(1000);
  });

  it("a signature by another key, or a changed digest, does not pass", async () => {
    const raw = await nodemailerSign(letter({ from: "billing@paperbird.example" }), "paperbird.example", "s1", OTHER);
    expect(await verdictOf(raw)).toBe("bad_signature");
    const p = (await prepared(await nodemailerSign(letter({ from: "billing@paperbird.example" }), "paperbird.example", "s1", SHOP))) as PreparedSignature[];
    const forged = p.map((x) => ({ ...x, h: Buffer.alloc(32, 7).toString("base64") }));
    expect((await verifyPreparedSignatures(forged, { keys: fakeKeys(TABLE), now: NOW })).reason).toBe("bad_signature");
  });

  it("aligned by the From's own domain or its organizational domain only", async () => {
    // The organizational domain signs for a host under it.
    expect(await verdictOf(await nodemailerSign(letter({ from: "alerts@mail.paperbird.example" }), "paperbird.example", "s1", SHOP)))
      .toBe("pass");
    // A host between the From's domain and its organizational domain is not the organization.
    expect(await verdictOf(await nodemailerSign(letter({ from: "alerts@eu.mail.paperbird.example" }), "mail.paperbird.example", "s1", SHOP)))
      .toBe("unaligned");
    // A suffix above the organization never aligns.
    expect(await verdictOf(await nodemailerSign(letter({ from: "alerts@paperbird.example" }), "example", "s1", OTHER)))
      .toBe("unaligned");
  });

  it("an allowance spent before the lookup reads key_budget, to be tried again", async () => {
    const p = (await prepared(await nodemailerSign(letter({ from: "billing@paperbird.example" }), "paperbird.example", "s1", SHOP))) as PreparedSignature[];
    const keys = fakeKeys(TABLE);
    expect((await verifyPreparedSignatures(p, { keys, now: NOW, budget: { remainingMs: 0 } })).reason).toBe("key_budget");
    expect(keys.calls).toEqual([]);
  });
});

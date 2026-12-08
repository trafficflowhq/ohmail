/**
 * THE IDENTITY FACT ON THE PHONE (mail 0148, acceptance 16): the row says the sentence before every
 * other badge, the copy twins carry both forms in both languages, and the German is du-form. The
 * phone reads the fact off the wire and holds no dictionary of its own.
 */
import type { EngineMessage } from "@ohmail/wire";
import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { MemoryMirrorStore, OhmailEngine, type SyncChange } from "@ohmail/client-engine";
import { withoutComments } from "../../../scripts/lib/source-scan.mjs";
import type { Mail } from "../src/state/model";
import { EN as en } from "../src/copy.en";
import { DE as de } from "../src/copy.de";

const ROW: Mail = {
  id: "m1", place: "ohbox", from: { name: "PostFinance", address: "kartenservice@freemail.example" },
  subject: "Bitte bestätigen", time: "09:12", body: "", unread: true, earlier: [],
} as unknown as Mail;

describe("the identity fact on the phone", () => {



  it("the copy twins carry every sentence in both languages, the German addressing the reader as du", () => {
    expect(en.senderCheckChip("UBS")).toBe("This sender is not UBS.");
    expect(de.senderCheckChip("UBS")).toBe("Dieser Absender ist nicht UBS.");
    const german = [
      de.senderCheckImpersonation("UBS", "ubs-sicherheit.example"), de.senderCheckImpersonationShared("UBS", "freemail.example"),
      de.screeningScopeShared("freemail.example"), de.rulesSharedProviderInert("freemail.example"),
    ];
    expect(german.filter((t) => /\b(Sie|Ihnen|Ihr|Ihre)\b/.test(t))).toEqual([]);
    expect(/\b(Sie|Ihnen|Ihr|Ihre)\b/.test("Entscheiden Sie pro Adresse.")).toBe(true);
  });
});

/**
 * AN UNCONFIRMED SENDER AT A BRAND'S OWN DOMAIN (`senderCheck.reason = "unverified"` on the wire): the
 * reader and the sender screen say the provider did not confirm it; the row draws no chip and speaks
 * nothing for it, and the pictures are not held, so it rides its own field and never `senderCheck`.
 */
describe("an unconfirmed brand sender on the phone", () => {
  const HERE = path.dirname(fileURLToPath(import.meta.url));
  const source = (rel: string) => withoutComments(fs.readFileSync(path.join(HERE, "..", rel), "utf8"));
  const date = "2026-10-18T10:30:00.000Z";
  const UNVERIFIED = { reason: "unverified" as const, brand: "PayPal", domainShared: false };
  const letter = (id: string, folder: string): EngineMessage => ({
    id, accountId: "acct", mailboxId: "mb", threadId: null, messageIdHeader: null,
    subject: "Your receipt", from: { name: "PayPal", address: "service@paypal.com" },
    to: [], cc: [], date, folder, snippet: "s", unread: true, hasAttachments: false, attachmentCount: 0,
    sensitivity: { sensitive: false, category: null, no_ai: false, no_forward: false, no_kb: false, priority: false },
    triage: null, labels: [], remoteContent: "none", updatedAt: date, senderCheck: UNVERIFIED,
  } as EngineMessage);
  async function mirrorOf(m: EngineMessage): Promise<MemoryMirrorStore> {
    const store = new MemoryMirrorStore();
    await store.load();
    await store.applyChanges([{ type: "message", op: "create", id: m.id, seq: 1, updatedAt: date, entity: m } as SyncChange]);
    return store;
  }

  it("the copy says it in both languages, the German addressing the reader as du", () => {
    expect(en.senderCheckUnverified("PayPal")).toBe("This message says it is from PayPal. Your mail provider did not confirm that.");
    expect(de.senderCheckUnverified("PayPal")).toBe("Diese Nachricht gibt an, von PayPal zu kommen. Dein Mailanbieter hat das nicht bestätigt.");
    expect(/\b(Sie|Ihnen|Ihr|Ihre)\b/.test(de.senderCheckUnverified("PayPal"))).toBe(false);
  });





  /* A GOVERNMENT'S UMBRELLA DOMAIN: the server names the domain (`admin.ch`), never the first office a
     dictionary lists under it. The phone maps no name of its own, so it must say exactly that one. */
});

/** A LETTER ITS PROVIDER FAILED (`authVerdict` the gate screens on): the reader says the check, in both languages. */
describe("a letter its provider failed, on the phone", () => {
  const date = "2026-11-01T10:30:00.000Z";
  const letter = (authVerdict: EngineMessage["authVerdict"]): EngineMessage => ({
    id: "m-f", accountId: "acct", mailboxId: "mb", threadId: null, messageIdHeader: null,
    subject: "New bank details", from: { name: "Accountant", address: "accountant@smallfirm.example" },
    to: [], cc: [], date, folder: "ohmail/Screener", snippet: "s", unread: true, hasAttachments: false, attachmentCount: 0,
    sensitivity: { sensitive: false, category: null, no_ai: false, no_forward: false, no_kb: false, priority: false },
    triage: null, labels: [], remoteContent: "none", updatedAt: date, authVerdict,
  } as EngineMessage);

  it("the copy says the check that failed, the German addressing the reader as du; the verbs in both", () => {
    expect(en.senderCheckFailed("me@example.test"))
      .toBe("Your mail provider checked whether this message is from me@example.test, and the check failed.");
    expect(de.senderCheckFailed("me@example.test"))
      .toBe("Dein Mailanbieter hat geprüft, ob diese Nachricht von me@example.test kommt, und die Prüfung ist fehlgeschlagen.");
    expect(/\b(Sie|Ihnen|Ihr|Ihre)\b/.test(de.senderCheckFailed("me@example.test"))).toBe(false);
    expect([en.failedNotFromYou, en.failedFromYou, en.failedNotFromThem, en.failedFromThem])
      .toEqual(["Not from you", "It's from you", "Not from them", "It's from them"]);
    expect([de.failedNotFromYou, de.failedFromYou, de.failedNotFromThem, de.failedFromThem])
      .toEqual(["Nicht von dir", "Doch von dir", "Nicht vom Absender", "Doch vom Absender"]);
  });

});

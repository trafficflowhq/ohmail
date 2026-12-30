import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { expect } from "vitest";
import {
  folderState,
  learningSignals,
  listAddresses,
  messageInstances,
  messages,
  rules,
  storeScreenerSuggestion,
  threads,
  type Tx,
} from "@trafficflow/db";
import { screenerAutoActPass, screenerActConsentFrom } from "@ohmail/organizer/screener-auto-act";
import { ScreenerService, type Db } from "@trafficflow/services";
import { materializeScreenerSuggestion } from "../../../packages/services/src/dto/screener-suggestion.js";
import type { Letter, World } from "./screener-protection.test.js";

const spam = "ohmail/Quarantine";
const waiting = "ohmail/Screener";
type Fixture = {
  w: World;
  db: Tx;
  bound: Db;
  letter(w: World, letter: Letter, opts?: { thread?: string; date?: Date; folder?: string }): Promise<string>;
  sentTo(w: World, to: string, opts?: { box?: string; mid?: string; date?: Date }): Promise<string>;
  invitation(w: World, messageId: string): PromiseLike<unknown>;
};

function save({ db, w }: Fixture, messageId: string, modelConfidence = 0.9) {
  return storeScreenerSuggestion(db, {
    accountId: w.accountId,
    messageId,
    destination: waiting,
    confidence: 0,
    spam: false,
    rationale: "",
    senderReason: "spam_hold",
    snapshot: {
      decision: "hold",
      destination: waiting,
      spam: false,
      confidence: 0,
      modelConfidence,
      modelSpam: true,
    },
  });
}
async function place(db: Tx, id: string) {
  return (await db.select().from(folderState).where(eq(folderState.messageId, id)))[0]!.desiredFolder;
}
type Case = [string, string, string?, string?, string?];
const wanted: Case[] = [
  ["sales@older.example", "Before connection", "domain"],
  ["sales@long.example", "Beyond recent copies", "domain"],
  ["old@free.example", "Earlier plus tag", "correspondent"],
  ["secure@different.example", "Vistanet: Your sign-in code", "code", "otp"],
  ["recover@different.example", "Vistanet: Reset your password", "reset", "password_reset"],
  ["bill@vistanet.example", "First invoice", "notice"],
  ["care@vistanet.example", "Broadband: Your first invoice", "notice"],
  ["letters@garden.example", "The garden in March", "protected"],
  ["digest@village.example", "The village in March", "protected"],
  ["billing@hosting.example", "Your invoice for December", "notice"],
  ["news@vistanet.example", "Weekend specials", "notice"],
  ["invoice@familiar.example", "Your invoice", "notice"],
  ["hello@crowded.example", "One kept letter", "protected"],
  ["customer@free.example", "Our first appointment"],
  ["orders@supplies.example", "Erinnerung", "domain"],
  ["practice@doctor.example", "Sprechstunde", "meeting"],
  ["house@rent.example", "Repairs", "correspondent"],
  ["office@school.example", "Schulausflug"],
  ["parcel@delivery.example", "Your package is on its way", "notice"],
  ["login@access.example", "Your sign-in code", "code", "otp"],
  ["help@access.example", "Reset your password", "reset", "password_reset"],
  ["visitor@meet.example", "Invitation to meet", "meeting"],
  ["shop@books.example", "Ihre Rechnung als PDF", "notice"],
  ["desk@myfirm.example", "Mittagessen", "colleague"],
  ["guest@reply.example", "Re: Planning", "reply"],
  ["f.riend+trip@free.example", "From the other mailbox", "correspondent"],
  ["martin@free.example", "Written to with dots", "correspondent"],
  ["a.nna@free.example", "Agenda", "admitted"],
  ["bea+trip@free.example", "Bilder", "admitted"],
  ["CASE@free.example", "Capital letters", "allowed"],
  ["shop@xn--bcher-kva.example", "Bücher", "admitted"],
  ["club+list@free.example", "Mitglieder", "admitted"],
  ["sales@store.example", "Order confirmation", "notice"],
  ["safety@notice.example", "Security alert", "security", "security_alert"],
  ["note@free.example", "Put back", "returned"],
  ["answer@free.example", "Earlier decision", "decided"],
  ["blocked@access.example", "Private", "excluded", "excluded"],
];
const junk: Case[] = [
  ["false@familiar.example", "Your invoice", undefined, undefined, "fail"],
  ["sales@myfirm.example", "Forged team update", undefined, undefined, "fail"],
  ["invoice@unknownshop.example", "Overdue invoice with PDF"],
  ["fake@myfirm.example", "Forged colleague", undefined, undefined, "fail"],
  ["unverified@private.example", "Unchecked colleague", undefined, undefined, "unavailable"],
  ["another@flood.example", "Only unsolicited letters"],
  ["promo@sorted.example", "Spring sale"],
  ["post@impostor.example", "Vistanet: Urgent transfer"],
  ["info@fresh.example", "Two days of mail"],
  ["ads@fake.example", "Re: Tomorrow"],
  ["refer@fake.example", "Invented reference"],
  ["local@fake.example", "Special offer for myfirm.example"],
  ["rank@web.example", "SEO services"],
  ["money@loan.example", "Sofortkredit"],
  ["news@coin.example", "Crypto bonus"],
  ["fee@parcel.example", "Paketgebühr bezahlen"],
  ["prize@lottery.example", "You won"],
  ["match@date.example", "Singles in Ihrer Nähe"],
  ["cure@health.example", "Discount medicine"],
  ["apps@design.example", "Improve your website"],
  ["sign@petition.example", "Sign our petition"],
  ["new@strange.example", "Angebot"],
  ["offer@free.example", "Special offer"],
  ["sale@unknown.example", "Sale", undefined, undefined, "unavailable"],
  ["fake@overdue.example", "Overdue invoice", undefined, undefined, "unavailable"],
  ["cash@prize.example", "Cash prize via online document"],
  ["fake@verify.example", "Vistanet: Verify your account", undefined, "verification"],
  ["fake@fail.example", "Ihre Rechnung", undefined, undefined, "fail"],
  ["invite@lure.example", "Invitation to meet"],
  ["one@bulk.example", "First stranger"],
  ["two@bulk.example", "Other stranger"],
];

async function olderCopies({ w, db, sentTo, letter }: Fixture) {
  const date = new Date(Date.UTC(2025, 1));
  await sentTo(w, "team@older.example", { box: w.b, date });
  await sentTo(w, "team@long.example");
  await sentTo(w, "old+trip@free.example");
  const newer = new Date(Date.UTC(2026, 11, 6));
  for (let i = 0; i < 2001; i += 100) {
    const copies = Array.from({ length: Math.min(100, 2001 - i) }, () => ({
      id: randomUUID(),
      uid: ++w.uid,
    }));
    await db.insert(messages).values(
      copies.map(({ id, uid }) => ({
        id,
        accountId: w.accountId,
        mailboxId: w.a,
        fromAddress: "me@myfirm.example",
        subject: "Later",
        date: newer,
        arrivedAt: newer,
        createdAt: newer,
        bodyHash: "body",
        dedupKey: id,
        toAddresses: [{ address: "other@later.example" }],
        nativeLocator: { folder: "Sent", ref: "1:" + uid },
      })),
    );
    await db.insert(messageInstances).values(
      copies.map(({ id, uid }) => ({
        messageId: id,
        accountId: w.accountId,
        mailboxId: w.a,
        folder: "Sent",
        uidvalidity: 1n,
        uid,
        isPrimary: true,
      })),
    );
  }
  for (const domain of ["delivery", "books", "store", "familiar", "myfirm"])
    await letter(w, { from: "support@" + domain + ".example", subject: "Before" }, { folder: "INBOX", date });
  for (const domain of ["flood", "crowded"]) {
    for (let i = 0; i < 65; i++)
      await letter(
        w,
        { from: "pitch@" + domain + ".example", subject: "Pitch" },
        { folder: "ohmail/Quarantine", date },
      );
  }
  await letter(w, { from: "one@crowded.example", subject: "Kept" }, { folder: "INBOX", date: newer });
  await letter(
    w,
    { from: "previous@fresh.example", subject: "Pitch" },
    { folder: "ohmail/Quarantine", date: new Date(Date.UTC(2026, 11, 9)) },
  );
}

/** Earlier letters in News and Receipts: opened there, placed there by the person, or only sorted there. */
async function sorted({ w, db, letter }: Fixture) {
  const earlier = (from: string, folder: string) =>
    letter(w, { from, subject: "Earlier" }, { folder, date: new Date(Date.UTC(2026, 10, 2)), unread: false });
  const opened = await earlier("letters@garden.example", "ohmail/News");
  await db.update(messages).set({ openReadAt: new Date() }).where(eq(messages.id, opened));
  const placed = await earlier("digest@village.example", "ohmail/News");
  await db.update(folderState).set({ decidedAt: new Date() }).where(eq(folderState.messageId, placed));
  await earlier("promo@sorted.example", "ohmail/News");
  await earlier("billing@hosting.example", "ohmail/Receipts");
}

async function facts(f: Fixture) {
  await olderCopies(f);
  await sorted(f);
  const { db, w, sentTo, letter } = f;
  const { accountId } = w;
  for (const match of ["anna@free.example", "bea@free.example", "case@free.example", "shop@bücher.example"])
    await db
      .insert(rules)
      .values({ accountId, kind: "sender", match, destination: "INBOX", provenance: "manual" });
  await sentTo(w, "other@supplies.example");
  await sentTo(w, "house@rent.example");
  await sentTo(w, "Mar.tin@free.example", { box: w.b });
  await sentTo(w, "Friend@free.example", { box: w.b });
  await sentTo(w, "host@elsewhere.example", { mid: "sent@private.example" });
  await db.insert(listAddresses).values({ accountId, address: "club@free.example", consentedBrands: [] });
  await db.insert(learningSignals).values({
    accountId,
    kind: "approval",
    label: "positive",
    destination: "INBOX",
    senderAddress: "club@free.example",
    triggeringActionId: randomUUID(),
  });
  for (const from of ["note+trip@free.example", "answer+trip@free.example"]) {
    const previous = await letter(w, { from, subject: "Earlier" }, { date: new Date(Date.UTC(2025, 1)) });
    await db
      .update(folderState)
      .set(from.startsWith("note") ? { autoFilingUndoneAt: new Date() } : { decidedAt: new Date() })
      .where(eq(folderState.messageId, previous));
  }
}
export async function checkSavedLetters(f: Fixture) {
  const { db, w, letter, invitation, bound } = f;
  const { accountId } = w;
  await facts(f);
  const [thread] = await db.insert(threads).values({ accountId }).returning();
  const rows = [];
  for (const [from, subject, reason, category, auth] of [...wanted, ...junk]) {
    const headers: Record<string, string[]> = {};
    if (subject === "Invented reference") headers.references = ["<invented@private.example>"];
    if (reason === "reply") headers["in-reply-to"] = ["<sent@private.example>"];
    if (from.startsWith("invite@")) headers["content-type"] = ["text/calendar; method=REQUEST"];
    const id = await letter(
      w,
      {
        from,
        subject,
        auth,
        headers,
        text: from.startsWith("cash@") ? "https://oak.example/document/d/prize" : "",
      },
      subject.endsWith("stranger") ? { thread: thread!.id } : {},
    );
    if (subject.endsWith("PDF"))
      await db.update(messages).set({ hasAttachments: true }).where(eq(messages.id, id));
    if (reason === "meeting") await invitation(w, id);
    if (category)
      await db
        .update(messages)
        .set({ sensitivityCategory: category === "excluded" ? null : category, noAi: true })
        .where(eq(messages.id, id));
    rows.push({ id, subject, reason, suggestion: await save(f, id) });
  }
  const ctx = { db: bound, accountId, userId: null, now: () => new Date(), requestId: randomUUID() };
  const page = await new ScreenerService({}).list(ctx, { limit: 100 });
  for (const { id, subject, reason, suggestion } of rows) {
    const shown = page.items.find((r) => r.messageId === id)?.aiSuggestion ?? null;
    const synced = await materializeScreenerSuggestion(bound, accountId, suggestion);
    if (reason === "allowed") {
      expect(shown).toBeNull();
      expect(synced).toBeNull();
      continue;
    }
    const display = !reason
      ? { decision: "no", spam: true, confidence: 0.9 }
      : ["correspondent", "conversation", "domain", "colleague", "protected"].includes(reason)
        ? { decision: "hold", holdReason: reason }
        : { decision: "hold", holdReason: "protected", holdDetail: reason };
    expect.soft(shown, subject).toMatchObject(display);
    expect.soft(synced, subject).toMatchObject(display);
  }
  const sibling = await letter(w, { from: "login@access.example", subject: "Buy now" });
  await save(f, sibling);
  const result = await screenerAutoActPass(bound as unknown as Tx, {
    accountId,
    consent: screenerActConsentFrom(accountId),
  });
  expect(result.failed).toBe(0);
  for (const { id, subject, reason } of rows)
    expect.soft(await place(db, id), subject).toBe(reason ? waiting : spam);
  expect.soft(await place(db, sibling), "offer beside a code").toBe(spam);
}

export async function checkLateChange(
  f: Fixture,
  change: "write" | "decision" | "copy" | "tagged write" | "return" | "company" | "invitation",
) {
  const { db, w, bound } = f;
  const { accountId } = w;
  const from = "late@sender.example";
  const id = await f.letter(w, { from, subject: "Earlier" });
  await save(f, id);
  const older = await f.letter(
    w,
    { from: "late+trip@sender.example", subject: "Older" },
    { date: new Date(Date.UTC(2025, 1)) },
  );
  let calls = 0;
  const result = await screenerAutoActPass(bound as unknown as Tx, {
    accountId,
    consent: {
      async stillGiven(tx) {
        if (++calls === 2) {
          if (change === "company") await f.sentTo(w, "colleague@sender.example", { box: w.b });
          if (change === "invitation") await f.invitation(w, id);
          if (change === "copy") await tx.delete(messageInstances).where(eq(messageInstances.messageId, id));
          if (change === "decision")
            await tx.update(folderState).set({ decidedAt: new Date() }).where(eq(folderState.messageId, id));
          if (change === "return")
            await tx
              .update(folderState)
              .set({ autoFilingUndoneAt: new Date() })
              .where(eq(folderState.messageId, older));
          if (change === "tagged write") await f.sentTo(w, "late+label@sender.example", { box: w.b });
          if (change === "write") await f.sentTo(w, from, { box: w.b });
        }
        return true;
      },
    },
  });
  expect(result.failed).toBe(0);
  expect(calls).toBeGreaterThan(1);
  expect(await place(db, id)).toBe(waiting);
}
export async function checkWaitingPage(f: Fixture, pause: boolean) {
  const { w, bound } = f;
  const { accountId } = w;
  let target = "";
  for (let i = 1; i <= 60; i++) {
    const id = await f.letter(
      w,
      { from: "visitor" + i + "@sender.example", subject: "Hello" },
      { date: new Date(Date.UTC(2026, 11, 12, 0, i)) },
    );
    await save(f, id, i === 55 ? 0.95 : 0.7);
    if (i === 55) target = id;
  }
  const pass = () =>
    screenerAutoActPass(bound as unknown as Tx, {
      accountId,
      consent: screenerActConsentFrom(accountId),
      until: () => pause,
    });
  if (pause) {
    expect((await pass()).capped).toBe(true);
    expect(await place(f.db, target)).toBe(waiting);
  }
  expect((await pass()).failed).toBe(0);
  expect(await place(f.db, target)).toBe(spam);
}

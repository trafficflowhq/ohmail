import { afterAll, beforeAll, vi, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { eq } from "../packages/db/test/_maintenance-role-fixture.js";
import { materializeScreenerSuggestion } from "../packages/services/src/dto/screener-suggestion.js";
import { toSuggestion } from "@ohmail/app-logic/screener/screener-suggest";
import { NO_RUN, suggestionWords } from "@ohmail/app-logic/screener";
import { claimedIdentity } from "@trafficflow/core/mail";
import {
  accounts, accountSettings, folderState, mailboxes, messageInstances, messageBodies, rules, messages, routingDecisions, readScreenerAdvice, type Tx,
} from "@trafficflow/db";
import { makeDb, closeDb } from "@trafficflow/db/cloud";
import { runMigrations } from "@trafficflow/db/admin";
import { PG_TEST_URL, realPgAvailable } from "@trafficflow/db/testing";
import { screenerAutoSuggestPass } from "@ohmail/organizer/screener-auto-suggest";
import { screenerAutoActPass, screenerActConsentFrom } from "@ohmail/organizer/screener-auto-act";
import { dbFor } from "@trafficflow/services/mail";
import { fakeSpendPort } from "../packages/organizer/test/_spendport.js";

vi.mock("../packages/core/src/brands.js", async importOriginal => {
  const actual = await importOriginal<typeof import("../packages/core/src/brands.js")>();
  const provider = { name: "Vistanet", aliases: ["vistanet"], domains: ["vistanet.example"], gate: ["vistanet"] };
  return { ...actual, BRANDS: [...actual.BRANDS, provider] };
});

const SCREENER = "ohmail/Screener";
const AFTER = new Date(Date.UTC(2026, 11, 11));

describe.skipIf(!(await realPgAvailable()))("Screener brand checks from the worker to the row", () => {
  let pool: ReturnType<typeof makeDb>;
  let db: Tx;
  beforeAll(async () => {
    await runMigrations(PG_TEST_URL);
    pool = makeDb(PG_TEST_URL);
    db = pool as unknown as Tx;
  });
  afterAll(async () => { if (pool) await closeDb(); });

  async function newWorld() {
    const accountId = randomUUID();
    await db.insert(accounts).values({ id: accountId, name: "screening" });
    const [box] = await db.insert(mailboxes).values({ accountId, provider: "imap", address: "reader@pond.example" }).returning();
    await db.insert(accountSettings).values({ accountId, autoSuggestAt: new Date(Date.UTC(2026, 11, 1)) });
    const gate = fakeSpendPort();
    gate.exclusive();
    return { accountId, mailboxId: box!.id, gate };
  }
  type World = Awaited<ReturnType<typeof newWorld>>;
  let uid = 0;
  async function held(w: World, fromAddress: string, date: Date, fields: { subject: string; authVerdict: string }) {
    const { accountId, mailboxId } = w;
    const [message] = await db.insert(messages).values({
      accountId, mailboxId, fromAddress, ...fields, date, createdAt: date, bodyHash: "body", dedupKey: randomUUID(),
      nativeLocator: { folder: SCREENER, ref: "1:" + ++uid },
    }).returning();
    const messageId = message!.id;
    await db.insert(folderState).values({
      accountId, messageId, desiredFolder: SCREENER, observedFolder: SCREENER, lastSetBy: "us", reconcileStatus: "reconciled", conflict: false,
    });
    await db.insert(messageInstances).values({ accountId, mailboxId, messageId, folder: SCREENER, uidvalidity: 1n, uid, isPrimary: true });
    return messageId;
  }
  const suggestionsOf = (w: World) => db.select().from(routingDecisions).where(eq(routingDecisions.accountId, w.accountId));
  const spam = "ohmail/Quarantine";

  it("files only confident forged-brand Spam and cold follow-ups, and confirms uncertain Spam", async () => {
    const w = await newWorld();
    const { accountId } = w;
    await db.update(accountSettings).set({ screenerAutoActAt: AFTER }).where(eq(accountSettings.accountId, accountId));
    const cases = [
      { domain: "lantern.example", subject: "Vistaнet.example: Votre espace client", name: "Accueil", forged: true, file: true },
      { domain: "fen.example", subject: "Vistanet: Accès au portail", name: "Bureau", forged: true, file: true, failedAuth: true },
      { domain: "reed.example", subject: "Votre dossier", name: "Vistаnet", forged: true, file: true, missingAuth: true },
      { domain: "willow.example", subject: "Vistanet: Une réponse vous attend", name: "Accueil", forged: true, file: true, legacy: true },
      { domain: "heath.example", subject: "Vistanet: Votre demande", name: "Accueil", forged: true, file: false, unsure: true },
      { domain: "vistanet.example", subject: "Vistanet: Accès au portail", name: "Vistanet", forged: false, file: false },
      { domain: "outreach.example", subject: "Re: Niko?", name: "Mira", forged: false, file: true, cold: true },
    ];
    const letters = [];
    for (const item of cases) {
      const fromAddress = "desk@" + item.domain;
      const id = await held(w, fromAddress, AFTER, { subject: item.subject, authVerdict: item.failedAuth ? "fail" : item.missingAuth ? "unavailable" : "pass" });
      const fact = claimedIdentity({ fromAddress, fromName: item.name, subject: item.subject });
      expect.soft(fact?.brand, item.domain).toBe(item.forged ? "Vistanet" : undefined);
      await db.update(messages).set({ fromName: item.name, senderCheck: fact ? "impersonation" : "none", senderCheckBrand: fact?.brand ?? null }).where(eq(messages.id, id));
      if (item.cold) await db.insert(messageBodies).values({ accountId, messageId: id, text: "Darf ich ein letztes Mal nachfragen, ob das Thema noch aktuell ist?" });
      letters.push({ ...item, id });
    }
    const suggest = () => screenerAutoSuggestPass(db, { accountId, credits: w.gate, classifier: {
      async classify(input) {
        const confidence = input.subject.endsWith("Votre demande") ? 0.76 : 0.96;
        return { destination: spam, confidence, spam: true, rationale: "Unwanted mail.", topic: "promotion" };
      },
    } });
    expect((await suggest()).bought).toBe(letters.length);
    await db.update(routingDecisions).set({
      destination: SCREENER, confidence: 0, spam: false, rationale: "", screenerTopic: "promotion",
      senderReason: "billing_advisory\n" + JSON.stringify({ decision: "hold", destination: SCREENER, confidence: 0, spam: false }),
      createdAt: AFTER,
    }).where(eq(routingDecisions.messageId, letters.find(item => item.legacy)!.id));
    expect.soft((await suggest()).bought).toBe(1);
    const rows = await suggestionsOf(w);
    for (const item of letters) {
      const row = rows.find(r => r.messageId === item.id)!;
      const { snapshot, senderReason } = readScreenerAdvice(row.senderReason);
      const visible = await materializeScreenerSuggestion(dbFor(pool, accountId), accountId, row.id);
      if (item.file) {
        expect.soft(row.destination, item.domain).toBe(spam);
        expect.soft(visible, item.domain).toMatchObject({ decision: "no", spam: true, confidence: 0.96 });
      } else {
        expect.soft(senderReason, item.domain).toBe("spam_hold");
        // The brand's own letter is a plain hold, for a look; an uncertain forgery is a Spam answer to accept.
        expect.soft(visible, item.domain).toMatchObject({ decision: "hold", ...(item.forged ? { modelSpam: true } : {}) });
        expect.soft(Boolean(visible?.modelSpam), item.domain).toBe(item.forged);
        const words = suggestionWords({
          id: item.id, segment: "waiting", from: { address: visible!.senderKey }, initial: "D",
          time: AFTER.toISOString(), scope: "sender", held: [], ai: toSuggestion({ ...visible!, rationale: row.rationale ?? "" }),
          ...(item.forged ? { checked: { reason: "impersonation" as const, brand: "Vistanet", domainShared: false, domain: item.domain } } : {}),
        }, NO_RUN);
        expect.soft(words.dest, item.domain).toBe(item.forged ? "spam" : null);
        expect.soft(words.badge, item.domain).toBe(item.forged ? null : "aiHoldChip");
        expect.soft(snapshot?.modelConfidence).toBe(item.unsure ? 0.76 : 0.96);
      }
    }
    const acted = await screenerAutoActPass(dbFor(pool, accountId) as unknown as Tx, { accountId, consent: screenerActConsentFrom(accountId) });
    expect(acted.failed).toBe(0);
    for (const item of letters) {
      const [state] = await db.select().from(folderState).where(eq(folderState.messageId, item.id));
      expect.soft(state?.desiredFolder, item.domain).toBe(item.file ? spam : SCREENER);
    }
    const learned = await db.select().from(rules).where(eq(rules.accountId, accountId));
    expect(learned.every(rule => rule.match.endsWith("outreach.example"))).toBe(true);
  });
});

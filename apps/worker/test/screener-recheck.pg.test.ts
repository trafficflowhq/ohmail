import { afterAll, beforeAll, onTestFinished, vi, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { createLogger, type ClassifierPort, type ClassifierInput, type Logger } from "@trafficflow/core";
import {
  accounts, accountSettings, bindDb, folderState, mailboxes, messageInstances, messageBodies, threads, rules, messages, routingDecisions, readScreenerAdvice, type Tx,
} from "@trafficflow/db";
import { makeDb, closeDb } from "@trafficflow/db/cloud";
import { runMigrations } from "@trafficflow/db/admin";
import { PG_TEST_URL, realPgAvailable } from "@trafficflow/db/testing";
import { screenerAutoSuggestPass } from "@ohmail/organizer/screener-auto-suggest";
import { SHARED_PROVIDER_DOMAINS } from "@trafficflow/core/rule-order";
import { screenerAutoActPass, screenerActConsentFrom } from "@ohmail/organizer/screener-auto-act";
import { materializeRule, MessageService, RulesService, withScreenerRuleRelease, type ServiceContext } from "@trafficflow/services/mail";
import { fakeSpendPort } from "../../../packages/organizer/test/_spendport.js";

const SCREENER = "ohmail/Screener";
const AFTER = new Date(Date.UTC(2026, 11, 11));

describe.skipIf(!(await realPgAvailable()))("the worker keeps a paid screening answer", () => {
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
  const debitsOf = (w: World) => w.gate.spends.filter(call => call.outcome.verdict === "ok");

  function realLog(): { log: Logger; named: (event: string) => Array<Record<string, unknown>> } {
    const lines: Array<Record<string, unknown>> = [];
    const log = createLogger({ service: "worker", level: "debug", sink: (l) => { lines.push(JSON.parse(l) as Record<string, unknown>); } });
    return { log, named: (event) => lines.filter((l) => l.event === event) };
  }

  const spam = "ohmail/Quarantine";
  const classifier: ClassifierPort = {
    async classify() {
      return { destination: spam, confidence: 0.96, spam: true, rationale: "Unsolicited.", topic: "promotion" };
    },
  };

  it("files only eligible Spam when enabled and learns from one rescue", async () => {
    const known = SHARED_PROVIDER_DOMAINS.has.bind(SHARED_PROVIDER_DOMAINS);
    const providers = vi.spyOn(SHARED_PROVIDER_DOMAINS, "has").mockImplementation(domain => domain === "shared.example" || known(domain));
    onTestFinished(() => { providers.mockRestore(); });
    await checkFiling(false);
    await checkFiling(true);
  });

  async function checkFiling(automatic: boolean) {
    const w = await newWorld();
    const { accountId } = w;
    if (automatic) await db.update(accountSettings).set({ screenerAutoActAt: AFTER }).where(eq(accountSettings.accountId, accountId));
    const add = (sender: string, subject: string) => held(w, sender, AFTER, { subject, authVerdict: "pass" });
    const first = "sales@studio.example";
    const shop = "shop@textiles.example";
    const prior = await add(shop, "Previous collection");
    await db.update(messages).set({ unread: false }).where(eq(messages.id, prior));
    await db.update(folderState).set({ desiredFolder: "ohmail/News", observedFolder: "ohmail/News" }).where(eq(folderState.messageId, prior));
    const ids = [
      await add(first, "Re: Mika?"),
      await add(shop, "Weihnachten mit einem Rabatt von 18 %"),
      await add("team@contacts.example", "Introducing our team"),
      await add("stock@catalogue.example", "Fresh stock"),
      await add("sales@leads.example", "New prospects"),
      await add("club@preview.example", "View our preview"),
    ];
    await db.insert(messageBodies).values([
      { accountId, messageId: ids[0]!, text: "Passt es gerade nicht? Ich frage nur noch einmal.", headers: { "in-reply-to": ["<missing@studio.example>"] } },
      { accountId, messageId: ids[1]!, headers: { "list-id": ["<store.textiles.example>"], "list-unsubscribe": ["<https://textiles.example/stop>"] } },
    ]);
    const suggest = () => screenerAutoSuggestPass(db, { accountId, classifier, credits: w.gate });
    expect((await suggest()).bought).toBe(ids.length);
    await db.update(routingDecisions).set({
      destination: SCREENER, confidence: 0, spam: false, rationale: "", screenerTopic: "promotion",
      senderReason: "billing_advisory\n" + JSON.stringify({ decision: "hold", destination: SCREENER, confidence: 0, spam: false }),
      createdAt: AFTER,
    }).where(eq(routingDecisions.messageId, ids[0]!));

    const protectedIds = [
      await add("friend@shared.example", "Saturday"),
      await add("colleague@office.example", "Re: Planning"),
      await add("person@office.example", "Minutes"),
      await add("contact@partner.example", "New appointment"),
      await add("desk@books.example", "Invoice for your order"),
    ];
    const earlier = await add("person@office.example", "Planning");
    const partner = await add("staff@partner.example", "Earlier appointment");
    for (const id of [earlier, partner]) {
      await db.update(folderState).set({ desiredFolder: "INBOX", observedFolder: "INBOX" }).where(eq(folderState.messageId, id));
    }
    const [thread] = await db.insert(threads).values({ accountId }).returning();
    for (const id of [earlier, protectedIds[1]!]) await db.update(messages).set({ threadId: thread!.id }).where(eq(messages.id, id));
    expect((await suggest()).bought).toBe(protectedIds.length + 1);
    const rows = await suggestionsOf(w);
    for (const id of ids) {
      const advice = rows.find(row => row.messageId === id);
      expect(advice).toMatchObject({ destination: spam, spam: true });
      if (automatic) expect.soft(advice!.confidence).toBe(0.96);
      else expect(advice!.confidence).toBeLessThan(0.9);
    }
    for (const id of protectedIds) {
      const advice = rows.find(row => row.messageId === id);
      expect(readScreenerAdvice(advice!.senderReason)).toMatchObject({ senderReason: "spam_hold", snapshot: { modelSpam: true } });
    }
    const bound = bindDb(pool, { account: accountId });
    const acted = await screenerAutoActPass(bound as unknown as Tx, { accountId, consent: screenerActConsentFrom(accountId) });
    expect(acted).toMatchObject({ ran: automatic, failed: 0 });
    const folder = async (id: string) => (await db.select().from(folderState).where(eq(folderState.messageId, id)))[0]!.desiredFolder;
    for (const id of protectedIds) expect(await folder(id)).toBe(SCREENER);
    for (const id of ids) expect(await folder(id)).toBe(automatic ? spam : SCREENER);
    const learned = async () => (await db.select().from(rules).where(eq(rules.accountId, accountId))).find(rule => rule.match === first);
    if (!automatic) {
      expect(await learned()).toBeUndefined();
      return;
    }
    const rule = await learned();
    expect(rule).toMatchObject({ destination: spam, provenance: "promoted", personDecidedAt: null });
    expect(await materializeRule(bound, accountId, rule!.id)).toMatchObject({ byOhmail: true });
    const ctx: ServiceContext = { db: bound, accountId, userId: null, now: () => new Date(), requestId: randomUUID() };
    await withScreenerRuleRelease(ctx, { messageIds: [ids[0]!], from: spam, to: "INBOX" },
      { ruleId: rule!.id, destination: "INBOX" }, new MessageService(), null,
      inside => new RulesService().update(inside, rule!.id, { destination: "INBOX", applyRetro: false }));
    expect(await folder(ids[0]!)).toBe("INBOX");
    expect(await learned()).toMatchObject({ destination: "INBOX", enabled: true, provenance: "manual", byOhmail: null, kind: "sender" });
    expect(await materializeRule(bound, accountId, rule!.id)).toMatchObject({ byOhmail: false });
  }

  it("files weak commercial evidence for one letter without teaching a sender rule", async () => {
    const w = await newWorld();
    const { accountId } = w;
    await db.update(accountSettings).set({ screenerAutoActAt: AFTER }).where(eq(accountSettings.accountId, accountId));
    const ids = [
      await held(w, "team@launch.example", AFTER, { subject: "Introducing our company", authVerdict: "pass" }),
      await held(w, "offers@market.example", AFTER, { subject: "Sale on Saturday", authVerdict: "pass" }),
    ];
    await screenerAutoSuggestPass(db, { accountId, classifier, credits: w.gate });
    await screenerAutoActPass(bindDb(pool, { account: accountId }) as unknown as Tx, { accountId, consent: screenerActConsentFrom(accountId) });
    for (const id of ids) {
      const [state] = await db.select().from(folderState).where(eq(folderState.messageId, id));
      expect(state?.desiredFolder).toBe(spam);
    }
    expect((await db.select().from(rules).where(eq(rules.accountId, accountId))).length).toBe(0);
  });

  it("rechecks the paid letter even after another one arrives without deciding the new one", async () => {
    const w = await newWorld();
    const { accountId } = w;
    await db.update(accountSettings).set({ screenerAutoActAt: AFTER }).where(eq(accountSettings.accountId, accountId));
    const add = (date: Date, subject: string) => held(w, "news@paint.example", date, { subject, authVerdict: "pass" });
    const older = await add(AFTER, "Re: Paint supply");
    const suggest = () => screenerAutoSuggestPass(db, { accountId, classifier, credits: w.gate });
    await suggest();
    await db.update(routingDecisions).set({
      destination: SCREENER, confidence: 0, spam: false, rationale: "", screenerTopic: "promotion",
      senderReason: "billing_advisory\n" + JSON.stringify({ decision: "hold", destination: SCREENER, confidence: 0, spam: false }),
      createdAt: AFTER,
    }).where(eq(routingDecisions.messageId, older));
    const newer = await add(new Date(Date.UTC(2026, 11, 12)), "Delivery update");
    expect(await suggest()).toMatchObject({ bought: 1, chargedAttempts: 0 });
    expect((await suggestionsOf(w)).map(row => row.messageId)).toEqual([older]);
    await screenerAutoActPass(bindDb(pool, { account: accountId }) as unknown as Tx, { accountId, consent: screenerActConsentFrom(accountId) });
    const folder = async (id: string) => (await db.select().from(folderState).where(eq(folderState.messageId, id)))[0]!.desiredFolder;
    expect(await folder(older)).toBe(spam);
    expect(await folder(newer)).toBe(SCREENER);
    expect(debitsOf(w)).toHaveLength(1);
  });

  it("records an authenticated sender verdict without logging mail fields", async () => {
    const w = await newWorld();
    const id = await held(w, "post@cedarhouse.example", AFTER, { subject: "Re: A proposal", authVerdict: "aligned" });
    const { log, named } = realLog();
    const classifier: ClassifierPort = {
      async classify() {
        return { destination: "ohmail/Quarantine", confidence: 0.96, spam: true, rationale: "Outreach.", topic: "promotion" };
      },
    };
    await screenerAutoSuggestPass(db, { accountId: w.accountId, classifier, credits: w.gate, log });
    const [row] = await db.select().from(routingDecisions).where(eq(routingDecisions.messageId, id));
    const original = { modelDestination: "ohmail/Quarantine", modelSpam: true, modelConfidence: 0.96 };
    expect.soft(readScreenerAdvice(row!.senderReason).snapshot).toMatchObject({ ...original, spam: true, decision: "no" });
    expect(named("screener_auto_suggest_sender_check")[0]).toMatchObject(original);
  });

  it("rechecks only this account's old held advice once, within the batch and without a second debit", async () => {
    const w = await newWorld();
    const other = await newWorld();
    const classifier = {
      screened: [] as ClassifierInput[],
      async classify(input: ClassifierInput) {
        this.screened.push(input);
        return { destination: "ohmail/News" as const, confidence: 0.8, rationale: "A newsletter.", spam: false };
      },
    };
    const run = (world: World, batch = 10) => screenerAutoSuggestPass(db, {
      accountId: world.accountId, classifier, credits: world.gate, batch,
    });
    for (const world of [w, other]) {
      for (const name of ["first", "second", "moved"]) {
        await held(world, name + "@maplehouse.example", AFTER, { subject: name, authVerdict: "aligned" });
      }
      await run(world);
      const rows = await suggestionsOf(world);
      expect(rows).toHaveLength(3);
      await db.update(routingDecisions).set({
        destination: SCREENER, confidence: 0, spam: false, rationale: "", screenerTopic: "promotion",
        senderReason: "billing_advisory\n" + JSON.stringify({ decision: "hold", destination: SCREENER, confidence: 0, spam: false }),
        createdAt: new Date(Date.UTC(2026, 11, 11)),
      }).where(eq(routingDecisions.accountId, world.accountId));
      await db.update(folderState).set({ desiredFolder: "INBOX" }).where(eq(folderState.messageId, rows[2]!.messageId));
    }
    classifier.screened.length = 0;
    expect(await run(w, 1)).toMatchObject({ bought: 1, chargedAttempts: 0 });
    expect(await run(w, 1)).toMatchObject({ bought: 1, chargedAttempts: 0 });
    expect((await run(w)).bought).toBe(0);
    expect(classifier.screened).toHaveLength(2);
    expect(await debitsOf(w)).toHaveLength(3);
    expect((await suggestionsOf(other)).every(row => row.destination === SCREENER)).toBe(true);
    expect((await suggestionsOf(w)).filter(row => row.destination === SCREENER)).toHaveLength(1);
  });

});

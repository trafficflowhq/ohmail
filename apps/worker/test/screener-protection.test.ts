import { afterAll, beforeAll, describe, it, vi, expect, onTestFinished } from "vitest";
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import type { ClassifierPort } from "@trafficflow/core";
import {
  messageInvitations, changeLog, learningSignals, listAddresses, storeScreenerSuggestion, accounts, accountSettings, bindDb, folderState, mailboxes, mailboxFolders, messageInstances, messageBodies, threads, rules, messages, routingDecisions, readScreenerAdvice, type Tx,
} from "@trafficflow/db";
import { makeDb, closeDb } from "@trafficflow/db/cloud";
import { runMigrations } from "@trafficflow/db/admin";
import { PG_TEST_URL, realPgAvailable, makeTestDb } from "@trafficflow/db/testing";
import { screenerAutoSuggestPass } from "@ohmail/organizer/screener-auto-suggest";
import { SHARED_PROVIDER_DOMAINS } from "@trafficflow/core/rule-order";
import { screenerAutoActPass, screenerActConsentFrom } from "@ohmail/organizer/screener-auto-act";
import { fakeSpendPort } from "../../../packages/organizer/test/_spendport.js";

import { ScreenerService, autoFiledSummary, undoAutoFiled } from "@trafficflow/services/mail";
import { materializeScreenerSuggestion } from "../../../packages/services/src/dto/screener-suggestion.js";

vi.mock("../../../packages/core/src/brands.js", async importOriginal => {
  const actual = await importOriginal<typeof import("../../../packages/core/src/brands.js")>();
  const provider = { name: "Vistanet", aliases: ["vistanet"], domains: ["vistanet.example"], gate: ["vistanet"] };
  return { ...actual, BRANDS: [...actual.BRANDS, provider] };
});

import { NOTIFICATIONS, SHARE_HOSTS, SHARE_RELAYS } from "../../../packages/core/src/document-share.js";
import { DOTLESS_HOSTS } from "../../../packages/core/src/sender-check.js";
import { checkSavedLetters, checkWaitingPage, checkLateChange } from "./screener-saved-letters.js";

const SCREENER = "ohmail/Screener";
const AFTER = new Date(Date.UTC(2026, 11, 11));
const PAST = new Date(Date.UTC(2025, 0, 1));
const sqlite = process.env.OHMAIL_TEST_DIALECT === "sqlite";

export type Letter = {
  from: string; subject: string; text?: string; headers?: Record<string, string[]>; auth?: string; topic?: "personal" | "work" | "newsletter";
};
type Setup = (w: World, heldId: string) => Promise<void>;
export interface World { accountId: string; a: string; b: string; uid: number }

describe.skipIf(!sqlite && !(await realPgAvailable()))("Screener automatic filing across stores", () => {
  let pool: ReturnType<typeof makeDb>;
  let db: Tx;
  beforeAll(async () => {
    if (sqlite) pool = await makeTestDb() as unknown as typeof pool;
    else {
      await runMigrations(PG_TEST_URL);
      pool = makeDb(PG_TEST_URL);
    }
    db = pool as unknown as Tx;
  });
  afterAll(async () => { if (!sqlite && pool) await closeDb(); });

  async function world(auto: boolean): Promise<World> {
    const accountId = randomUUID();
    await db.insert(accounts).values({ id: accountId, name: "review" });
    const [a] = await db.insert(mailboxes).values({ accountId, provider: "imap", address: "me@myfirm.example", createdAt: new Date(Date.UTC(2026, 10, 1)) }).returning();
    const [b] = await db.insert(mailboxes).values({ accountId, provider: "imap", address: "me@private.example", createdAt: new Date(Date.UTC(2026, 10, 1)) }).returning();
    for (const box of [a!, b!]) for (const folder of ["INBOX", "Sent", "Archive", SCREENER]) {
      await db.insert(mailboxFolders).values({ accountId, mailboxId: box.id, folder });
    }
    await db.insert(accountSettings).values({ accountId, autoSuggestAt: new Date(Date.UTC(2026, 11, 1)), ...(auto ? { screenerAutoActAt: AFTER } : {}) });
    return { accountId, a: a!.id, b: b!.id, uid: 0 };
  }

  async function letter(w: World, l: Letter, o: { folder?: string; box?: string; date?: Date; to?: string[]; mid?: string; unread?: boolean; thread?: string } = {}) {
    const folder = o.folder ?? SCREENER;
    const box = o.box ?? w.a;
    const date = o.date ?? AFTER;
    const [m] = await db.insert(messages).values({
      accountId: w.accountId, mailboxId: box, fromAddress: l.from, subject: l.subject, snippet: (l.text ?? "").slice(0, 200),
      authVerdict: l.auth ?? "pass", date, createdAt: date, arrivedAt: date, bodyHash: "body", dedupKey: randomUUID(),
      unread: o.unread ?? true,
      toAddresses: (o.to ?? ["me@myfirm.example"]).map(address => ({ address })),
      ...(o.mid ? { messageIdHeader: o.mid } : {}),
      ...(o.thread ? { threadId: o.thread } : {}),
      nativeLocator: { folder, ref: "1:" + ++w.uid },
    }).returning();
    await db.insert(folderState).values({
      accountId: w.accountId, messageId: m!.id, desiredFolder: folder, observedFolder: folder, lastSetBy: "us", reconcileStatus: "reconciled", conflict: false,
    });
    await db.insert(messageInstances).values({ accountId: w.accountId, mailboxId: box, messageId: m!.id, folder, uidvalidity: 1n, uid: w.uid, isPrimary: true });
    if (l.text || l.headers) await db.insert(messageBodies).values({ accountId: w.accountId, messageId: m!.id, text: l.text ?? "", headers: l.headers ?? {} });
    return m!.id;
  }
  const invitation = (w: World, messageId: string) => db.insert(messageInvitations).values({
    accountId: w.accountId, mailboxId: w.a, messageId, uid: randomUUID(), method: "REQUEST", organizer: "host@meet.example",
  });
  const sentTo = (w: World, to: string, o: { box?: string; date?: Date; mid?: string; thread?: string } = {}) =>
    letter(w, { from: "me@myfirm.example", subject: "Hello", text: "Hi" }, { folder: "Sent", box: o.box, date: o.date ?? new Date(Date.UTC(2026, 11, 5)), to: [to], mid: o.mid, thread: o.thread, unread: false });

  const classify = (l: Letter): ClassifierPort => ({
    async classify() {
      return { destination: "ohmail/Quarantine", confidence: 0.97, spam: true, rationale: "Unsolicited.", topic: l.topic ?? "promotion" };
    },
  });

  async function saved() {
    const w = await world(true);
    return { w, db, letter, invitation, sentTo, bound: bindDb(pool, { account: w.accountId }) };
  }
  it("uses account facts and the individual letter for saved Spam", async () => {
    const known = SHARED_PROVIDER_DOMAINS.has.bind(SHARED_PROVIDER_DOMAINS);
    onTestFinished(() => { vi.restoreAllMocks(); });
    vi.spyOn(SHARED_PROVIDER_DOMAINS, "has").mockImplementation(d => d === "free.example" || known(d));
    const original = DOTLESS_HOSTS.get.bind(DOTLESS_HOSTS);
    vi.spyOn(DOTLESS_HOSTS, "get").mockImplementation(d => d === "free.example" ? d : original(d));
    SHARE_HOSTS.push("oak.example");
    onTestFinished(() => { SHARE_HOSTS.pop(); });
    await checkSavedLetters(await saved());
  }, 120_000);

  it.each(["write", "copy", "decision", "tagged write", "return", "company", "invitation"] as const)("rechecks a late %s before filing", async change => {
    await checkLateChange(await saved(), change);
  });
  it.each([false, true])("reaches clear Spam behind fifty retained senders, with a pause %s", async pause => {
    await checkWaitingPage(await saved(), pause);
  }, 120_000);

  it("reads the same saved Spam answer on the page, in sync and when filing", async () => {
    const known = SHARED_PROVIDER_DOMAINS.has.bind(SHARED_PROVIDER_DOMAINS);
    onTestFinished(() => { vi.restoreAllMocks(); });
    vi.spyOn(SHARED_PROVIDER_DOMAINS, "has").mockImplementation(d => d === "free.example" || known(d));
    SHARE_HOSTS.push("oak.example");
    SHARE_RELAYS.push("oak.example");
    NOTIFICATIONS.push({ local: "share", domain: "oak.example", relay: {
      service: "Oak", domains: ["oak.example"], senders: ["share"], policy: "never", notificationOnly: true,
    } });
    onTestFinished(() => { SHARE_HOSTS.pop(); SHARE_RELAYS.pop(); NOTIFICATIONS.pop(); });
    const spam = "ohmail/Quarantine";
    const service = new ScreenerService({});
    const w = await world(true);
    const { accountId } = w;
    const bound = bindDb(pool, { account: accountId });
    const ctx = { db: bound, accountId, userId: null, now: () => AFTER, requestId: randomUUID() };
    const pass = () => screenerAutoActPass(bound as unknown as Tx, { accountId, consent: screenerActConsentFrom(accountId) });
    const stored = async (messageId: string, confidence = 0.95, learned = false) => {
      const held = { destination: SCREENER, spam: false, confidence: 0, rationale: "Unwanted offer.", senderReason: "spam_hold" };
      return storeScreenerSuggestion(db, {
        accountId, messageId, ...held, personalized: learned,
        snapshot: { decision: "hold", destination: SCREENER, spam: false, confidence: 0,
          modelDestination: spam, modelSpam: true, modelConfidence: confidence },
        ...(learned ? { filing: { ...held, destination: "INBOX", confidence: 0.99, senderReason: "none" } } : {}),
      });
    };
    const junk = [
      "Gewinn abholen", "Free casino credits", "Ihr Sofortkredit", "Discount medicine",
      "Paketgebühr bezahlen", "Fake job offer", "Krypto ohne Risiko", "Buy followers",
      "Letzte Chance auf den Bonus", "Cheap leads", "Erbschaft aus dem Ausland",
      "Unclaimed refund", "Werbung für Solarstrom", "Survey prize", "Vistanet: Neue Mitteilung", "Tagesplan",
    ];
    const moved: string[] = [];
    const cases = [];
    for (const [index, subject] of junk.entries()) {
      const from = subject === "Tagesplan" ? "staff@myfirm.example" : index === 0 ? "sales@free.example" : "news@offer" + index + ".example";
      const id = await letter(w, { from, subject, auth: subject === "Tagesplan" ? "unavailable" : ["pass", "unavailable", "unauthenticated"][index % 3],
        ...(index % 4 === 2 ? { headers: { "list-unsubscribe": ["<https://offers.example/stop>"] } } : {}) });
      const confidence = index === 0 ? 0.9 : 0.95;
      const suggestion = await stored(id, confidence, index === 3);
      cases.push({ id, suggestion, subject, display: { decision: "no", spam: true, destination: spam, confidence } });
      moved.push(id);
    }
    const holds = [
      ["client@birch.example", "Our appointment", "correspondent"],
      ["friend@free.example", "Unser Treffen", "correspondent"],
      ["team@pine.example", "Kundenkonto", "domain"],
      ["team@myfirm.example", "Schedule", "colleague"],
      ["office@private.example", "Büro", "colleague"],
      ["share@oak.example", "Project notes", "share"],
      ["group@list.example", "Mitglieder", "protected"],
      ["return@reed.example", "I put this back", "protected"],
      ["news@reed.example", "A different letter", "protected"],
      ["notice@vistanet.example", "Vistanet: Your monthly bill", "protected"],
      ["bill@vistanet.example", "Ihre Rechnung ist fällig", "protected"],
      ["support@vistanet.example", "Vistanet: Update your details", "protected"],
      ["reader@club.example", "Previously kept", "protected"],
      ["guest@visit.example", "Re: Project", "conversation"],
      ["member@trade.example", "Unanswered invitation", "protected"],
      ["note@kept.example", "Schon entschieden", "protected"],
    ] as const;
    for (const [from, subject, holdReason] of holds) {
      const id = await letter(w, { from, subject, auth: "pass",
        ...(holdReason === "share" ? { text: "https://oak.example/document/d/sample" } : {}),
        ...(holdReason === "conversation" ? { headers: { "in-reply-to": ["<project@host.example>"] } } : {}) });
      if (holdReason === "correspondent") await sentTo(w, from);
      if (holdReason === "domain") await sentTo(w, "other@pine.example");
      if (holdReason === "conversation") {
        const [thread] = await db.insert(threads).values({ accountId }).returning();
        const parent = await letter(w, { from: "host@host.example", subject: "Project" },
          { folder: "INBOX", thread: thread!.id, to: [from], mid: "project@host.example", unread: false, date: PAST });
        await db.update(folderState).set({ decidedAt: AFTER }).where(eq(folderState.messageId, parent));
        await db.update(messages).set({ threadId: thread!.id }).where(eq(messages.id, id));
      }
      if (subject === "Schon entschieden") await db.update(folderState).set({ decidedAt: AFTER }).where(eq(folderState.messageId, id));
      if (subject === "Mitglieder") {
        await db.insert(listAddresses).values({ accountId, address: from, consentedBrands: [] });
        await db.insert(learningSignals).values({ accountId, kind: "approval", label: "positive", destination: "INBOX",
          senderAddress: from, triggeringActionId: randomUUID() });
      }
      if (from.endsWith("@reed.example")) {
        const previous = subject === "I put this back" ? id : await letter(w, { from, subject: "Earlier" }, { date: PAST });
        await db.update(folderState).set({ autoFilingUndoneAt: AFTER }).where(eq(folderState.messageId, previous));
      }
      if (subject === "Previously kept" || subject === "Unanswered invitation") {
        await letter(w, { from, subject: "Earlier" }, { folder: subject === "Previously kept" ? "INBOX" : "Projects", date: PAST });
      }
      const suggestion = holdReason === "conversation" ? await storeScreenerSuggestion(db, {
        accountId, messageId: id, destination: spam, confidence: 0.5, spam: true, rationale: "", senderReason: "none",
        snapshot: { decision: "no", destination: spam, spam: true, confidence: 0.5, modelSpam: true, modelConfidence: 0.95 },
      }) : await stored(id);
      cases.push({ id, suggestion, subject, display: { decision: "hold", holdReason } });
    }
    const uncertain = await letter(w, { from: "sales@maybe.example", subject: "Cheap watches" });
    cases.push({ id: uncertain, subject: "Cheap watches", suggestion: await stored(uncertain, 0.89),
      display: { decision: "hold", modelConfidence: 0.89 } });
    const legacy = await letter(w, { from: "visitor@old.example", subject: "Thursday meeting", text: "Can we meet after lunch?" });
    const verdict = { destination: spam, spam: true, confidence: 0.99 } as const;
    const previous = await storeScreenerSuggestion(db, {
      accountId, messageId: legacy, ...verdict, rationale: "", senderReason: "none",
      snapshot: { ...verdict, decision: "no" },
    });
    cases.push({ id: legacy, subject: "Thursday meeting", suggestion: previous, display: { decision: "hold", spam: false } });
    const admitted = await letter(w, { from: "team@allowed.example", subject: "Allowed" });
    const admittedAdvice = await stored(admitted);
    await db.insert(rules).values({ accountId, kind: "sender", match: "team@allowed.example", destination: "INBOX", provenance: "manual" });
    const page = await service.list(ctx, { limit: 100 });
    expect(page.items.find(r => r.messageId === admitted)?.aiSuggestion ?? null).toBeNull();
    expect(await materializeScreenerSuggestion(bound, accountId, admittedAdvice)).toBeNull();
    for (const item of cases) {
      expect.soft(page.items.find(r => r.messageId === item.id)?.aiSuggestion, item.subject).toMatchObject(item.display);
      expect.soft(await materializeScreenerSuggestion(bound, accountId, item.suggestion), item.subject).toMatchObject(item.display);
    }
    const place = async (id: string) => (await db.select().from(folderState).where(eq(folderState.messageId, id)))[0]!.desiredFolder;
    await db.update(accountSettings).set({ screenerAutoActAt: null }).where(eq(accountSettings.accountId, accountId));
    expect((await pass()).ran).toBe(false);
    await db.update(accountSettings).set({ screenerAutoActAt: AFTER }).where(eq(accountSettings.accountId, accountId));
    await db.update(accounts).set({ aiEnabled: false }).where(eq(accounts.id, accountId));
    expect((await pass()).ran).toBe(false);
    for (const id of moved) expect(await place(id)).toBe(SCREENER);
    await db.update(accounts).set({ aiEnabled: true }).where(eq(accounts.id, accountId));
    const sibling = await letter(w, { from: "sales@free.example", subject: "Gratisreisen" });
    const siblingAdvice = await stored(sibling);
    moved.push(sibling);
    for (const result of await Promise.all([pass(), pass()])) expect(result.failed).toBe(0);
    for (const item of cases) expect.soft(await place(item.id), item.subject).toBe(moved.includes(item.id) ? spam : SCREENER);
    expect(await place(admitted)).toBe(SCREENER);
    expect((await db.select().from(rules).where(eq(rules.accountId, accountId))).map(r => r.match)).toEqual(["team@allowed.example"]);
    const filed = () => autoFiledSummary(bound as unknown as Tx, accountId);
    expect((await filed()).items.map(r => r.messageId).sort()).toEqual([...moved].sort());
    const after = await service.list(ctx, { limit: 100 });
    expect(after.items.length).toBe(page.items.length - junk.length);
    expect(after.total).toBe(page.total! - junk.length);
    expect(await service.waitingCount(ctx, w.a)).toEqual({ senders: after.total });
    const placements = await db.select().from(folderState).where(eq(folderState.accountId, accountId));
    expect(placements.filter(row => row.desiredFolder === spam)).toHaveLength(moved.length);
    const next = await letter(w, { from: "sales@free.example", subject: "New letter" });
    expect((await service.list(ctx, { limit: 100 })).items.find(r => r.messageId === next)?.aiSuggestion).toBeNull();
    const gate = fakeSpendPort();
    gate.exclusive();
    await screenerAutoSuggestPass(db, { accountId, classifier: classify({ from: "sales@free.example", subject: "New letter" }), credits: gate });
    expect((await service.list(ctx, { limit: 100 })).items.find(r => r.messageId === next)?.aiSuggestion)
      .toMatchObject({ spam: true, confidence: 0.97 });
    expect((await undoAutoFiled(ctx, { messageIds: [sibling] })).putBack).toEqual([sibling]);
    const changes = await db.select().from(changeLog).where(eq(changeLog.accountId, accountId));
    expect(changes.filter(c => c.entityType === "message" && c.op === "move" && c.entityId === sibling)).toHaveLength(2);
    expect(changes.some(c => c.entityId === siblingAdvice && c.op === "update")).toBe(true);
    expect(await materializeScreenerSuggestion(bound, accountId, siblingAdvice))
      .toMatchObject({ decision: "hold", holdReason: "protected" });
    await stored(sibling);
    await stored(next);
    await pass();
    expect(await place(next)).toBe(SCREENER);
    expect(await place(sibling)).toBe(SCREENER);
    expect((await filed()).items).toHaveLength(moved.length - 1);
  }, 120_000);

  let count = 0;
  async function run(label: string, expectFiled: boolean | "letter", l: Letter, setup?: Setup, auto = true) {
    const w = await world(auto);
    const id = await letter(w, l);
    if (setup) await setup(w, id);
    const gate = fakeSpendPort();
    gate.exclusive();
    await screenerAutoSuggestPass(db, { accountId: w.accountId, classifier: classify(l), credits: gate });
    await screenerAutoActPass(bindDb(pool, { account: w.accountId }) as unknown as Tx, { accountId: w.accountId, consent: screenerActConsentFrom(w.accountId) });
    const [fs] = await db.select().from(folderState).where(eq(folderState.messageId, id));
    const [rd] = await db.select().from(routingDecisions).where(eq(routingDecisions.messageId, id));
    const advice = rd ? readScreenerAdvice(rd.senderReason) : undefined;
    const rule = (await db.select().from(rules).where(eq(rules.accountId, w.accountId))).length;
    count++;
    expect.soft(fs!.desiredFolder, label).toBe(expectFiled ? "ohmail/Quarantine" : SCREENER);
    if (expectFiled !== true || advice?.senderReason === "letter_only") expect.soft(rule, label).toBe(0);
    if (expectFiled || !auto) {
      expect.soft(advice?.snapshot, label).toMatchObject({ modelSpam: true, spam: true, confidence: 0.97 });
    }
  }

  it("distinguishes known people from first letters when the model strongly recommends Spam", async () => {
    const known = SHARED_PROVIDER_DOMAINS.has.bind(SHARED_PROVIDER_DOMAINS);
    onTestFinished(() => { vi.restoreAllMocks(); });
    vi.spyOn(SHARED_PROVIDER_DOMAINS, "has").mockImplementation(d => d === "freemail.example" || known(d));
    const plain = (from: string, subject: string, text = "Hi, a short note."): Letter => ({ from, subject, text });

    // --- controls: cold / bulk strangers
    await run("cold Re: with dangling In-Reply-To, new company", true,
      { ...plain("sales@coldco.example", "Re: Jonas?", "Ich frage nur noch einmal nach."), headers: { "in-reply-to": ["<x1@coldco.example>"] } });
    await run("bulk promotion List-Id+Unsub, new company", true,
      { ...plain("news@shopco.example", "Festliche Weihnachten mit 18 % Preisnachlass", "Unsere Angebote."), headers: { "list-id": ["<promo.shopco.example>"], "list-unsubscribe": ["<https://shopco.example/u>"] } });
    await run("auto-filing OFF: cold Re:", false,
      { ...plain("sales@coldco2.example", "Re: Jonas?", "Ich frage nur noch einmal nach."), headers: { "in-reply-to": ["<x1@coldco2.example>"] } }, undefined, false);

    // --- (1) correspondents
    await run("wrote to exact address (custom domain)", false, plain("bob@acme.example", "Offer"), w => sentTo(w, "bob@acme.example").then(() => {}));
    await run("wrote to exact, letter From has different case", false, plain("CaseTest@custom.example", "Offer"), w => sentTo(w, "casetest@custom.example").then(() => {}));
    await run("wrote from 2nd mailbox (alias side)", false, plain("bob@acme3.example", "Offer"), w => sentTo(w, "bob@acme3.example", { box: w.b }).then(() => {}));
    await run("wrote to freemail address", false, plain("anna@freemail.example", "Quick question about the 20% deposit"), w => sentTo(w, "anna@freemail.example").then(() => {}));
    await run("wrote to freemail sender's plus-address", false, plain("anna@freemail.example", "Quick question about the 20% deposit"), w => sentTo(w, "anna+trip@freemail.example").then(() => {}));
    await run("wrote to them BEFORE mailbox was added (history)", false, plain("carl@oldclient.example", "Next project"), w => sentTo(w, "carl@oldclient.example", { date: PAST }).then(() => {}));
    await run("wrote to them BEFORE mailbox was added, freemail", false, plain("dora@freemail.example", "Re: our trip"), w => sentTo(w, "dora@freemail.example", { date: PAST }).then(() => {}));

    // --- conversation / Ohbox
    await run("thread peer in INBOX (same thread)", false, plain("eva@thread.example", "Re: Planning"), async (w, id) => {
      const [t] = await db.insert(threads).values({ accountId: w.accountId }).returning();
      const peer = await letter(w, plain("other@thread.example", "Planning"), { folder: "INBOX", thread: t!.id });
      await db.update(folderState).set({ decidedAt: AFTER }).where(eq(folderState.messageId, peer));
      await db.update(messages).set({ threadId: t!.id }).where(eq(messages.id, id));
    });
    await run("sender already in Ohbox (INBOX, non-bulk)", false, plain("fritz@known.example", "Offer"), w => letter(w, plain("fritz@known.example", "Earlier"), { folder: "INBOX" }).then(() => {}));
    await run("sender history only in Archive (read)", false, plain("gina@archived.example", "Update"), w => letter(w, plain("gina@archived.example", "Earlier"), { folder: "Archive", unread: false }).then(() => {}));
    await run("domain colleague in Ohbox (non-bulk)", false, plain("hans@partner.example", "Minutes"), w => letter(w, plain("ida@partner.example", "Earlier"), { folder: "INBOX" }).then(() => {}));
    await run("domain colleague in Ohbox but letter is bulk", true,
      { ...plain("news@partner2.example", "Newsletter"), headers: { "list-unsubscribe": ["<https://partner2.example/u>"] } },
      w => letter(w, plain("ida@partner2.example", "Earlier"), { folder: "INBOX" }).then(() => {}));

    // --- (2) replies
    await run("reply, In-Reply-To = sent copy in other mailbox", false,
      { ...plain("jan@newclient.example", "Re: Proposal"), headers: { "in-reply-to": ["<sent-1@private.example>"] } },
      w => sentTo(w, "someone-else@elsewhere.example", { box: w.b, mid: "sent-1@private.example" }).then(() => {}));
    await run("reply, cited sent copy DELETED", false,
      { ...plain("kai@newclient2.example", "Re: Proposal"), headers: { "in-reply-to": ["<sent-2@myfirm.example>"] } },
      async w => { const s = await sentTo(w, "office@elsewhere.example", { mid: "sent-2@myfirm.example" }); await db.update(messages).set({ deletedAt: new Date() }).where(eq(messages.id, s)); });
    await run("reply before Sent copy synced (cites own-domain id)", "letter",
      { ...plain("lea@newclient3.example", "Re: Proposal"), headers: { "in-reply-to": ["<unsynced-3@myfirm.example>"] } });
    await run("reply before Sent synced, freemail sender", "letter",
      { ...plain("max@freemail.example", "Re: Saturday"), headers: { "in-reply-to": ["<unsynced-4@myfirm.example>"] } });

    // --- other real-letter shapes
    await run("invoice from new vendor (Rechnung)", "letter", plain("billing@vendor.example", "Ihre Rechnung Nr. 4471", "Anbei die Rechnung."));
    await run("invoice EN 'Invoice no. 88213 from Fernwood'", "letter", plain("accounts@fernwood.example", "Invoice no. 88213 from Fernwood", "Please find attached."));
    await run("order shipped", "letter", plain("orders@newshop.example", "Your package is on its way", "Tracking: 123"));
    await run("password reset (no code)", "letter", plain("no-reply@newapp.example", "Reset your password", "Click the link to choose a new password."));
    await run("sign-up confirmation", "letter", plain("hello@newapp2.example", "Confirm your email address", "Please confirm your account by clicking the link."));
    await run("calendar invitation", false, { ...plain("lisa@agency.example", "Invitation: Kickoff @ Tue 16 Dec 2026 10:00 - 11:00", "You have been invited."), headers: { "content-type": ["text/calendar; method=REQUEST"] } }, async (w, id) => { await invitation(w, id); });
    await run("first letter, real person, own custom domain", "letter", plain("nora@noralang.example", "Hello from Nora", "We met at the conference last week."));
    await run("first letter, real person, freemail, Christmas greeting", "letter", plain("olga@freemail.example", "Frohe Weihnachten!", "Liebe Grüße von Olga"));
    await run("first letter, real person, freemail, 'Re:' no thread", "letter", plain("paul@freemail.example", "Re: dinner", "See you Friday"));
    await run("first letter, real person, freemail, plain", "letter", plain("quinn@freemail.example", "Hello", "Remember me from school?"));
    await run("subscribed list, List-Id, read before in Lists folder", false,
      { ...plain("dev@lists.project.example", "[dev] release plan"), headers: { "list-id": ["<dev.project.example>"], "list-post": ["<mailto:dev@lists.project.example>"] } },
      w => letter(w, { ...plain("dev@lists.project.example", "[dev] older") }, { folder: "Archive", unread: false }).then(() => {}));
    await run("forward from colleague's domain (Fwd:)", "letter", plain("rita@colleaguefirm.example", "Fwd: contract draft", "See below."));
    await run("forward from colleague, freemail (WG:)", "letter", plain("sam@freemail.example", "WG: Vertrag", "Siehe unten."));

    expect(count).toBe(32);
    await run("user folder", false, plain("staff@workshop.example", "Schedule"), w =>
      letter(w, plain("staff@workshop.example", "Earlier"), { folder: "Projects", unread: false }).then(() => {}));
    await run("attached calendar", false, { ...plain("team@atelier.example", "Workshop"),
      headers: { "content-type": ["application/octet-stream; name=meeting.ics"] } }, async (w, id) => { await invitation(w, id); });
    await run("new work domain", "letter", { ...plain("team@builder.example", "Plans"), topic: "work" });
    await run("personal topic", "letter", { ...plain("person@mountains.example", "Hike"), topic: "personal" });

    const campaigns: Array<[string, Letter, Setup | undefined]> = [
      ["a: cold Re: <name>? citing nothing held", { ...plain("sales@prospectfirm.example", "Re: Malin?", "Ich wollte nur kurz nachfragen, ob Sie meine letzte Nachricht gesehen haben."),
        headers: { "in-reply-to": ["<a1b2@prospectfirm.example>"], references: ["<a0@prospectfirm.example> <a1b2@prospectfirm.example>"] } }, undefined],
      ["b: bulk 'Winterfest mit 17 % Nachlass', prior in Promotions+News, domain 1 in Ohbox",
        { ...plain("news@modehaus.example", "Winterfest mit 17 % Nachlass", "Unsere Angebote zum Fest."), headers: { "list-id": ["<promo.modehaus.example>"], "list-unsubscribe": ["<https://modehaus.example/u>"] } },
        async w => {
          for (let i = 0; i < 3; i++) await letter(w, plain("news@modehaus.example", "Sale " + i), { folder: "Promotions", unread: i > 0, date: PAST });
          await letter(w, plain("news@modehaus.example", "Neu"), { folder: "ohmail/News", unread: false, date: PAST });
          await letter(w, plain("info@modehaus.example", "Ihre Anfrage"), { folder: "INBOX", unread: false, date: PAST });
        }],
      ["c: company intro, no headers", plain("team@saasvendor.example", "Introducing our analytics suite", "We help companies like yours grow revenue."), undefined],
      ["d: DE offer '20% auf Visitenkarten', no headers", plain("angebote@druckerei.example", "Ihr exklusives Angebot: 20% auf Visitenkarten", "Nur diese Woche."), undefined],
      ["e: sales pitch 'quick call'", plain("hello@agencyx.example", "Quick question about your website", "We build websites for businesses like yours. Would you have 15 minutes for a call next week to discuss how we can help?"), undefined],
      ["f: Black Friday with List-Unsubscribe only", { ...plain("marketing@eventco.example", "Black Friday: Tickets jetzt sichern", "Nur heute."), headers: { "list-unsubscribe": ["<https://eventco.example/u>"] } }, undefined],
    ];
    for (const [label, l, setup] of campaigns) await run(label + " [auto ON]", true, l, setup, true);
    for (const [label, l, setup] of campaigns) await run(label + " [auto OFF]", false, l, setup, false);

    // letter-only: weak commercial signal files the letter, never a rule
    await run("letter-only: new company, topic promotion, plain subject", true, plain("kontakt@neufirma.example", "Anfrage", "Guten Tag, kurze Frage."));
    await run("new company, topic work", "letter", { ...plain("pm@buildco.example", "Projektplan im Frühjahr", "Anbei der Plan."), topic: "work" });
    await run("new company, topic personal", "letter", { ...plain("tom@tomsdomain.example", "Long time", "How are you?"), topic: "personal" });
    await run("new company, topic newsletter, no headers", "letter", { ...plain("updates@startup.example", "December update", "Here is what we shipped."), topic: "newsletter" });
    // Sent copy only in Cc, before mailbox added
    await run("wrote to them in Cc before mailbox was added", false, plain("cc-person@ccfirm.example", "Next steps"), async w => {
      const s = await sentTo(w, "other@elsewhere.example", { date: PAST });
      await db.update(messages).set({ ccAddresses: [{ address: "CC-Person@ccfirm.example" }] }).where(eq(messages.id, s));
    });
    // history under a Dovecot-style "INBOX.Promotions" path (shop promo)
    await run("bulk promo, prior letters in INBOX.Promotions", true,
      { ...plain("deals@shop2.example", "Weihnachtsaktion 15 %"), headers: { "list-id": ["<x.shop2.example>"], "list-unsubscribe": ["<https://shop2.example/u>"] } },
      w => letter(w, plain("deals@shop2.example", "older"), { folder: "INBOX.Promotions", unread: false, date: PAST }).then(() => {}));
    // stranger Re: citing an own-domain id (forged)
    await run("cold Re: citing a forged own-domain id", "letter",
      { ...plain("sales@coldco3.example", "Re: Malin?", "Nur kurz nachgefragt."), headers: { "in-reply-to": ["<zz@myfirm.example>"] } });

    // superseded legacy hold: older advice repaired, newer letter from the same sender is a real reply
    async function legacy(label: string, withSent: boolean, auto = true) {
      const w = await world(auto);
      const classifier = classify({ from: "", subject: "" });
      const sender = withSent ? "pat@legacyco2.example" : "pat@legacyco.example";
      const old = await letter(w, plain(sender, "Unser Angebot", "Nur diese Woche 20 % Rabatt."), { date: new Date(Date.UTC(2026, 11, 11, 8)) });
      const gate = fakeSpendPort(); gate.exclusive();
      await screenerAutoSuggestPass(db, { accountId: w.accountId, classifier, credits: gate });
      await db.update(routingDecisions).set({
        destination: SCREENER, confidence: 0, spam: false, rationale: "", screenerTopic: "promotion",
        senderReason: "billing_advisory\n" + JSON.stringify({ decision: "hold", destination: SCREENER, confidence: 0, spam: false }),
        createdAt: new Date(Date.UTC(2026, 11, 11, 9)),
      }).where(eq(routingDecisions.messageId, old));
      if (withSent) await sentTo(w, sender, { mid: "sent-l@myfirm.example" });
      const newer = await letter(w, { ...plain(sender, "Re: Hello", "Danke für Ihre Antwort."), headers: { "in-reply-to": ["<sent-l@myfirm.example>"] } }, { date: new Date(Date.UTC(2026, 11, 12)) });
      const r1 = await screenerAutoSuggestPass(db, { accountId: w.accountId, classifier, credits: gate });
      await screenerAutoActPass(bindDb(pool, { account: w.accountId }) as unknown as Tx, { accountId: w.accountId, consent: screenerActConsentFrom(w.accountId) });
      const f = async (id: string) => (await db.select().from(folderState).where(eq(folderState.messageId, id)))[0]!.desiredFolder;
      const rule = (await db.select().from(rules).where(eq(rules.accountId, w.accountId))).length;
      const debits = gate.spends.filter((c) => c.outcome.verdict === "ok").length;
      expect.soft(await f(old), label).toBe(auto && !withSent ? "ohmail/Quarantine" : SCREENER);
      expect.soft(await f(newer), label).toBe(SCREENER);
      expect.soft(r1.bought, label).toBe(withSent ? 0 : 1);
      expect.soft(rule, label).toBe(0);
      expect.soft(debits, label).toBe(1);
    }
    await legacy("superseded legacy hold, newer letter is a reply (auto ON)", false);
    await legacy("superseded legacy hold, person wrote to sender since (auto ON)", true);
    await legacy("superseded legacy hold (auto OFF)", false, false);
  }, 300_000);
});

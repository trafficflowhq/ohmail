import { afterAll, beforeAll, describe, it, vi, expect, onTestFinished } from "vitest";
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import type { ClassifierPort } from "@trafficflow/core";
import {
  accounts, accountSettings, folderState, mailboxes, mailboxFolders, messageInstances, messageBodies, threads, rules, messages, routingDecisions, readScreenerAdvice, type Tx,
} from "@trafficflow/db";
import { makeDb, closeDb } from "@trafficflow/db/cloud";
import { runMigrations } from "@trafficflow/db/admin";
import { PG_TEST_URL, realPgAvailable, makeTestDb } from "@trafficflow/db/testing";
import { screenerAutoSuggestPass } from "@ohmail/organizer/screener-auto-suggest";
import { SHARED_PROVIDER_DOMAINS } from "@trafficflow/core/rule-order";
import { screenerAutoActPass, screenerActConsentFrom } from "@ohmail/organizer/screener-auto-act";
import { dbFor } from "@trafficflow/services/mail";
import { fakeSpendPort } from "../../../packages/organizer/test/_spendport.js";

const SCREENER = "ohmail/Screener";
const AFTER = new Date(Date.UTC(2026, 11, 11));
const PAST = new Date(Date.UTC(2025, 0, 1));
const sqlite = process.env.OHMAIL_TEST_DIALECT === "sqlite";

type Letter = {
  from: string; subject: string; text?: string; headers?: Record<string, string[]>; auth?: string; topic?: "personal" | "work" | "newsletter";
};
type Setup = (w: World, heldId: string) => Promise<void>;
interface World { accountId: string; a: string; b: string; uid: number }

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
  const sentTo = (w: World, to: string, o: { box?: string; date?: Date; mid?: string; thread?: string } = {}) =>
    letter(w, { from: "me@myfirm.example", subject: "Hello", text: "Hi" }, { folder: "Sent", box: o.box, date: o.date ?? new Date(Date.UTC(2026, 11, 5)), to: [to], mid: o.mid, thread: o.thread, unread: false });

  const classify = (l: Letter): ClassifierPort => ({
    async classify() {
      return { destination: "ohmail/Quarantine", confidence: 0.97, spam: true, rationale: "Unsolicited.", topic: l.topic ?? "promotion" };
    },
  });

  let count = 0;
  async function run(label: string, expectFiled: boolean, l: Letter, setup?: Setup, auto = true) {
    const w = await world(auto);
    const id = await letter(w, l);
    if (setup) await setup(w, id);
    const gate = fakeSpendPort();
    gate.exclusive();
    await screenerAutoSuggestPass(db, { accountId: w.accountId, classifier: classify(l), credits: gate });
    await screenerAutoActPass(dbFor(pool, w.accountId) as unknown as Tx, { accountId: w.accountId, consent: screenerActConsentFrom(w.accountId) });
    const [fs] = await db.select().from(folderState).where(eq(folderState.messageId, id));
    const [rd] = await db.select().from(routingDecisions).where(eq(routingDecisions.messageId, id));
    const advice = rd ? readScreenerAdvice(rd.senderReason) : undefined;
    const rule = (await db.select().from(rules).where(eq(rules.accountId, w.accountId))).length;
    count++;
    expect.soft(fs!.desiredFolder, label).toBe(expectFiled ? "ohmail/Quarantine" : SCREENER);
    if (!expectFiled) expect.soft(rule, label).toBe(0);
    if (expectFiled || !auto) {
      expect.soft(advice?.snapshot, label).toMatchObject({ modelSpam: true, spam: true, confidence: auto ? 0.97 : 0.5 });
    }
  }

  it("protects personal mail even when the model strongly recommends Spam", async () => {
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
      await db.update(messages).set({ threadId: t!.id }).where(eq(messages.id, id)); void peer;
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
    await run("reply before Sent copy synced (cites own-domain id)", false,
      { ...plain("lea@newclient3.example", "Re: Proposal"), headers: { "in-reply-to": ["<unsynced-3@myfirm.example>"] } });
    await run("reply before Sent synced, freemail sender", false,
      { ...plain("max@freemail.example", "Re: Saturday"), headers: { "in-reply-to": ["<unsynced-4@myfirm.example>"] } });

    // --- other real-letter shapes
    await run("invoice from new vendor (Rechnung)", false, plain("billing@vendor.example", "Ihre Rechnung Nr. 4471", "Anbei die Rechnung."));
    await run("invoice EN 'Invoice no. 88213 from Fernwood'", false, plain("accounts@fernwood.example", "Invoice no. 88213 from Fernwood", "Please find attached."));
    await run("order shipped", false, plain("orders@newshop.example", "Your package is on its way", "Tracking: 123"));
    await run("password reset (no code)", false, plain("no-reply@newapp.example", "Reset your password", "Click the link to choose a new password."));
    await run("sign-up confirmation", false, plain("hello@newapp2.example", "Confirm your email address", "Please confirm your account by clicking the link."));
    await run("calendar invitation", false, { ...plain("lisa@agency.example", "Invitation: Kickoff @ Tue 16 Dec 2026 10:00 - 11:00", "You have been invited."), headers: { "content-type": ["text/calendar; method=REQUEST"] } });
    await run("first letter, real person, own custom domain", false, plain("nora@noralang.example", "Hello from Nora", "We met at the conference last week."));
    await run("first letter, real person, freemail, Christmas greeting", false, plain("olga@freemail.example", "Frohe Weihnachten!", "Liebe Grüße von Olga"));
    await run("first letter, real person, freemail, 'Re:' no thread", false, plain("paul@freemail.example", "Re: dinner", "See you Friday"));
    await run("first letter, real person, freemail, plain", false, plain("quinn@freemail.example", "Hello", "Remember me from school?"));
    await run("subscribed list, List-Id, read before in Lists folder", false,
      { ...plain("dev@lists.project.example", "[dev] release plan"), headers: { "list-id": ["<dev.project.example>"], "list-post": ["<mailto:dev@lists.project.example>"] } },
      w => letter(w, { ...plain("dev@lists.project.example", "[dev] older") }, { folder: "Archive", unread: false }).then(() => {}));
    await run("forward from colleague's domain (Fwd:)", false, plain("rita@colleaguefirm.example", "Fwd: contract draft", "See below."));
    await run("forward from colleague, freemail (WG:)", false, plain("sam@freemail.example", "WG: Vertrag", "Siehe unten."));

    expect(count).toBe(32);
    await run("user folder", false, plain("staff@workshop.example", "Schedule"), w =>
      letter(w, plain("staff@workshop.example", "Earlier"), { folder: "Projects", unread: false }).then(() => {}));
    await run("attached calendar", false, { ...plain("team@atelier.example", "Workshop"),
      headers: { "content-type": ["application/octet-stream; name=meeting.ics"] } });
    await run("new work domain", false, { ...plain("team@builder.example", "Plans"), topic: "work" });
    await run("personal topic", false, { ...plain("person@mountains.example", "Hike"), topic: "personal" });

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
    await run("new company, topic work", false, { ...plain("pm@buildco.example", "Projektplan im Frühjahr", "Anbei der Plan."), topic: "work" });
    await run("new company, topic personal", false, { ...plain("tom@tomsdomain.example", "Long time", "How are you?"), topic: "personal" });
    await run("new company, topic newsletter, no headers", false, { ...plain("updates@startup.example", "December update", "Here is what we shipped."), topic: "newsletter" });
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
    await run("cold Re: citing a forged own-domain id", false,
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
      await screenerAutoActPass(dbFor(pool, w.accountId) as unknown as Tx, { accountId: w.accountId, consent: screenerActConsentFrom(w.accountId) });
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

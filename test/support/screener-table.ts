import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import { HttpAdapter, MemoryMirrorStore, OhmailEngine, consentPartition, presentationReader, screenerSegments,
  type SyncChange } from "@ohmail/client-engine";
import type { EngineMessage } from "@ohmail/wire";
import { cutlineFor, decideScreener, indexConsentRules, readSenderActivity } from "@trafficflow/core/consent-placement";
import { plannedDecision, SCREENER_ACT_DENY_BAR } from "@ohmail/organizer/screener-auto-act";
import { makeDrizzleRepo, readScreeningEvidence } from "@trafficflow/core/adapters/drizzle-repo";
import { adoptExternalPlacement, capSuggestion, classifierHeaderFacts, isRelayShare, planChange, senderCheck, senderFacts, sharePairMatch,
  SOFT_CEILING, storedSuggestionReason } from "@trafficflow/core/mail";
import { accountOfMessage, accounts, accountSettings, contacts, folderState, mailboxes, messageBodies, messages, routingDecisions, rules, threads,
  SCREENER_REVIEW_STATUS, SCREENER_SUGGESTION_PROVENANCE } from "@trafficflow/db";
import { FakeRepo } from "../../packages/core/test/fakes.js";
import { dbFor, MessageService, ScreenerService, withAccountTx, type ServiceContext } from "@trafficflow/services/mail";
import { bridgeTx } from "../../packages/services/src/context.js";
import { materializeMessage, messageRowToDTO, ruleRowToDTO } from "../../packages/services/src/dto/materialize.js";
import { ago, cases, gate, now, type Arrival, type Letter } from "./screener-cases.js";
import { storedScreenerRules, type Db } from "../../packages/services/test/_screener-same-answer.js";

const address = (local: string, domain = "orchard.example") => [local, domain].join("@");
const own = address("reader", "atelier.example");

// Exercise the gate with the original headers, then carry its facts through both stores.
async function arrive(a: Arrival) {
  const [local, host, name, subject] = {
    drive: ["drive-shares-noreply", "google.com", "Google Drive", "Please review this document"],
    transfer: ["noreply", "wetransfer.com", "WeTransfer", "Alex sent you files via WeTransfer"],
    impostor: ["notice", "files.example", "Box", "Please review this document"],
  }[a.service] as [string, string, string, string];
  const alex = address("alex");
  const other = address("sam");
  const replies = a.reply === "missing" ? [] : a.reply === "double" ? [alex, other] : [a.reply === "other" ? other : alex];
  const repo = Object.assign(new FakeRepo(), {
    hasWrittenTo: async (_account: string, to: string) => !!a.written && to === alex,
  });
  if (a.learned) repo.rules.push({
    kind: "share", id: "remembered", match: sharePairMatch(a.learned === "other" ? "Dropbox" : "WeTransfer", alex),
    enabled: a.learned !== "disabled", byOhmail: a.learned === "automatic", destination: "INBOX",
    effect: "allow", priority: 0, provenance: "manual", subjectContains: null, bodyContains: null,
  });
  const raw = Buffer.from([
    "From: " + name + " <" + address(local, host) + ">",
    ...replies.map(r => "Reply-To: " + r),
    "Authentication-Results: mx.example; dmarc=pass header.from=" + host +
      "; dkim=" + (a.signature === "fail" ? "fail" : "pass") + " header.d=" + host,
    "Subject: " + subject, "", "Please see the document.",
  ].join("\r\n"));
  const { new: plan } = await planChange({
    type: "create", locator: { folder: "INBOX", ref: "1:1" }, raw, internalDate: now,
  }, { repo, accountId: "account", mailboxId: "mailbox", readerMode: false,
    trustedAuthservIds: new Set(a.signature === "untrusted" ? [] : ["mx.example"]), ownAddresses: new Set([own]) });
  expect(plan?.desired).toBe(a.expected);
  return plan!;
}

export function decisionTable(database: () => Db) {
  it.each(cases)("%s", async (_name, scenario, place, reason, representative) => {
    const db = database();
    const accountId = randomUUID();
    const ctx: ServiceContext = { accountId, userId: null, db: dbFor(db, accountId),
      now: () => now, requestId: "screener" };
    const baselineAt = scenario.scope === "rolling" ? null : now;
    const screeningScope = scenario.scope === "all_time" ? "all_time" : "window";
    const dormancyDays = scenario.days ?? 60;
    const done = scenario.importAge === null ? null : ago(scenario.importAge ?? 120);
    await db.insert(accounts).values({ id: accountId, name: "sample" });
    await db.insert(accountSettings).values({ accountId, screeningBaselineAt: baselineAt, screeningScope, dormancyDays });
    const [box] = await db.insert(mailboxes).values({
      accountId, provider: "imap", address: own, initialImportCompletedAt: done,
      organizerRole: scenario.moveToGate === "reader" ? "reader" : "organizer",
      ...(scenario.moveToGate && { organizeConsentedAt: ago(1), trashFolder: "Trash" }),
    }).returning();
    const mailboxId = box!.id;
    const plan = scenario.ingest && await arrive(scenario.ingest);
    const from = plan?.normalized.from.address ?? (scenario.own ? own :
      scenario.share || scenario.sibling?.share ? address("message", "adobe.com") : address("robin.fern", scenario.direct ? "workshop-acme.example" : undefined));
    const direct = scenario.direct;
    const insert = async (row: Letter, ref: string, threadId?: string) => {
      const folder = row.moveToGate === "reader" ? "INBOX" : row.moveToGate === "restore" ? "Trash"
        : plan?.desired ?? row.folder ?? gate;
      const date = row.age === null ? null : ago(row.age ?? 0);
      const createdAt = ago(row.recorded ?? row.age ?? 0);
      const arrivedAt = row.arrival === null ? null : row.arrival === undefined ? date : ago(row.arrival);
      const fromName = plan?.normalized.from.name ?? direct?.name ?? (row.share ? "Sam via Adobe Acrobat" : "Robin Fern");
      const subject = plan?.normalized.subject ?? direct?.subject ?? (scenario.advice ? "Re: Workshop timetable" : "Notes");
      const snippet = plan?.snippet ?? direct?.snippet ?? (scenario.advice === "pitch"
        ? "Hi, we build websites for companies like yours. Can we book a short call?"
        : "Hello team, I have put together the notes from our call. We agreed to start at noon.");
      const [message] = await db.insert(messages).values({
        accountId, mailboxId, dedupKey: randomUUID(), bodyHash: randomUUID(), nativeLocator: { folder, ref },
        date, createdAt, arrivedAt, unread: row.unread ?? false, fromAddress: from, fromName, subject, snippet,
        ...(threadId && { threadId }),
        ...(direct && { toAddresses: [{ name: null, address: own }] }),
        senderCheck: row.claim || plan?.senderCheck ? "impersonation" : null,
        senderCheckBy: row.claim === "legacy" ? null : row.claim ?? (plan ? "ingest" : null),
        senderCheckBrand: row.claim ? "Box" : plan?.senderCheck?.brand ?? null,
        unconfirmedHold: plan?.unconfirmedHold ?? row.held ?? false,
        authVerdict: plan?.authVerdict ?? (row.failed ? "fail" : "pass"),
      }).returning();
      const [state] = await db.insert(folderState).values({
        accountId, messageId: message!.id, desiredFolder: folder, observedFolder: folder,
        trashedFrom: row.moveToGate === "restore" ? gate : null,
        decidedAt: row.decided ? now : null, lastSetBy: "us", reconcileStatus: "reconciled", conflict: false,
      }).returning();
      if (row.moveToGate) {
        const id = message!.id;
        const service = new MessageService();
        if (row.moveToGate === "reader") {
          await withAccountTx(ctx, tx => adoptExternalPlacement({
            repo: makeDrizzleRepo(bridgeTx(tx)), accountId, mailboxId, observedSince: ago(1),
          }, id, "INBOX", gate));
        } else if (row.moveToGate === "restore") {
          expect((await service.restore(ctx, id)).restoreTo).toBe(gate);
        } else {
          await service.move(ctx, id, { folder: "INBOX", from: gate });
          await service.move(ctx, id, { folder: gate, from: "INBOX" });
        }
        const moved = await materializeMessage(ctx.db, accountId, id);
        expect(moved).toMatchObject({ folder: gate, placeDecided: true });
        return moved as EngineMessage;
      }
      return messageRowToDTO(message!, state, undefined, undefined) as EngineMessage;
    };
    const letter = await insert(scenario, "1:1");
    const sibling = scenario.sibling && await insert(scenario.sibling, "1:2");
    const mail = sibling ? [letter, sibling] : [letter];
    if (scenario.rule) await db.insert(rules).values({
      accountId, kind: scenario.domain ? "domain" : "sender", match: scenario.domain ? from.split("@")[1]! : from,
      destination: scenario.rule, enabled: !scenario.disabled, provenance: scenario.promoted ? "promoted" : "manual",
    });
    if (scenario.contact) await db.insert(contacts).values({ accountId, address: from });
    const [review] = scenario.review ? await db.insert(routingDecisions).values({
      accountId, messageId: letter.id, inputProvenance: SCREENER_SUGGESTION_PROVENANCE,
      status: SCREENER_REVIEW_STATUS, destination: gate, confidence: 0.4,
    }).returning() : [];
    const decisions = (await storedScreenerRules(db, accountId)).map(r => ruleRowToDTO(r));
    const service = new ScreenerService({});
    const page = await service.list(ctx);
    const ids = representative ? [representative === "letter" ? letter.id : sibling!.id] : [];
    expect(page.items.map(item => item.messageId)).toEqual(ids);
    expect(page.total).toBe(ids.length);
    expect((await service.waitingCount(ctx, mailboxId)).senders).toBe(ids.length);

    let seq = 0;
    const change = <T extends { id: string }>(type: string, entity: T) =>
      ({ type, entity, id: entity.id, seq: ++seq, op: "create", updatedAt: now.toISOString() });
    const creates = [...mail.map(m => change("message", m)), ...decisions.map(r => change("rule", r))] as SyncChange[];
    if (review) creates.push(change("screener_suggestion", {
      ...review, review: true, decision: "hold", destination: gate,
    }) as SyncChange);
    const store = new MemoryMirrorStore();
    const adapter = new HttpAdapter({ fetch: async () => Response.json(page) });
    const engine = new OhmailEngine({ store, adapter, now: () => now, storePolicy: { mode: "full" } });
    await engine.hydrate();
    await store.applyChanges(creates);
    const opts = { now, baselineAt, screeningScope, dormancyDays, ownAddresses: [own],
      firstImportDoneAt: { [mailboxId]: done?.toISOString() ?? null } };
    const partition = consentPartition(store, opts);
    expect(partition.placeOf.get(letter.id)).toBe(place);
    expect(partition.history.some(m => m.id === letter.id)).toBe(place === null);

    // An authoritative page resolves undecided Inbox mail and excludes already admitted senders.
    await engine.refreshScreenerWaiting();
    const reader = engine.read();
    const covered = consentPartition(reader, opts);
    if (scenario.ingest) expect(covered.placeOf.get(letter.id)).toBe(scenario.ingest.expected);
    const presented = presentationReader(reader, covered);
    const segments = screenerSegments(presented, now, "en", "UTC", [own]);
    expect(segments.source).toBe("store");
    expect(segments.waiting.map(row => row.id)).toEqual(ids);
    if (page.items[0]?.share) {
      expect(segments.waiting[0]?.share).toEqual(page.items[0].share);
    }
    expect(segments.waitingTotal).toBe(ids.length);

    if (scenario.advice) {
      const signals = senderCheck({ fromAddress: from, subject: letter.subject, snippet: letter.snippet,
        screening: { mailboxAddress: own, writtenToDomain: false, providerSpam: false, domainInOhbox: false,
          headers: classifierHeaderFacts({}, false), directRecipientCount: 4 } });
      const advice = capSuggestion({ destination: "ohmail/Screened", topic: "other", spam: false, confidence: 0.6,
        rationale: scenario.advice === "pitch" ? "A sales offer." : "Leave this in the Screener for a decision." }, signals);
      expect(advice.destination).toBe(scenario.advice === "pitch" ? "ohmail/Screened" : "INBOX");
    }

    if (direct) {
      const read = async (id: string) => (await readScreeningEvidence(bridgeTx(ctx.db), accountId, [id])).get(id)!;
      if (direct.prior) {
        const [thread] = await db.insert(threads).values({ accountId }).returning();
        const threadId = thread!.id;
        const header = address("earlier", "relay.example");
        const pitch = direct.prior === "pitch";
        const sent = direct.prior === "sent";
        await db.insert(messages).values({
          accountId, mailboxId, threadId, messageIdHeader: header, dedupKey: randomUUID(), bodyHash: randomUUID(),
          nativeLocator: { folder: sent || direct.prior === "filed" ? "Sent" : "INBOX", ref: "1:2" }, date: ago(1), arrivedAt: ago(1),
          fromAddress: pitch || direct.prior === "filed" ? from : own, toAddresses: [{ name: null, address: sent ? from : own }],
          subject: pitch ? "Studio growth" : "Today",
          snippet: pitch ? "Hi Rowan, I noticed your studio is growing fast. We help teams book more meetings with outbound. Open to a short call next week?" : "Can we meet at three?",
        });
        const threaded = await insert(scenario, "1:3", threadId);
        const peer = await read(threaded.id);
        expect(peer.threadPeer).toBe(true);
        expect.soft(peer.ownThreadPeer).toBe(sent);
        expect.soft(!!senderCheck({ fromAddress: from, fromName: threaded.from.name, subject: threaded.subject,
          snippet: threaded.snippet, authVerdict: "pass", screening: peer }).personalLetter).toBe(sent);

        // The original letter has no thread. Exercise its reference independently.
        await db.insert(messageBodies).values({ messageId: letter.id, accountId: accountOfMessage(letter.id),
          text: direct.snippet, headers: { "in-reply-to": ["<" + header + ">"] } });
      }
      const screening = await read(letter.id);
      if (direct.prior) {
        expect(screening.citesMessage).toBe(true);
        expect.soft(screening.citesOwnMessage).toBe(direct.prior === "sent");
      }
      expect(screening.directRecipientCount).toBe(1);
      const input = { fromAddress: from, fromName: letter.from.name, subject: letter.subject, snippet: letter.snippet,
        authVerdict: "pass", screening };
      const signals = senderCheck(input);
      const decline = { destination: "ohmail/Screened", spam: false, confidence: 0.97,
        rationale: "Unsolicited outreach." } as const;
      const positive = direct.expected === "recap" || direct.expected === "reply";
      expect(!!signals.personalLetter).toBe(positive);
      expect(senderFacts(signals)).not.toContain("personal letter");
      for (const topic of ["work", "other", "job", "security", "banking", "government", "promotion", "newsletter", "webinar"] as const) {
        const proposal = { ...decline, topic };
        const advice = capSuggestion(proposal, signals, undefined, true);
        if (positive && (topic === "work" || topic === "other")) {
          expect(advice).toMatchObject({ destination: "INBOX", reasonCode: "personal_letter", confidence: SOFT_CEILING });
        } else {
          expect(advice).toEqual(proposal);
        }
      }

      const planFor = (advice: ReturnType<typeof capSuggestion>) => plannedDecision(from, {
        ...advice, id: "suggestion", messageId: letter.id, authVerdict: "pass", mailboxAddress: own,
        senderReason: storedSuggestionReason(advice),
      }, { deny: SCREENER_ACT_DENY_BAR }, false);
      if (direct.expected === "decline") {
        const pitch = capSuggestion({ ...decline, topic: "promotion" }, signals, undefined, true);
        expect(planFor(pitch)?.appliedFolder).toBe(decline.destination);
      } else {
        const topic = positive ? "work" : direct.expected;
        const advice = capSuggestion({ ...decline, topic }, signals, undefined, true);
        expect(advice).toMatchObject({ destination: "INBOX", reasonCode: "personal_letter", confidence: SOFT_CEILING });
        expect(planFor(advice)).toBeNull();
      }

      if (direct.expected === "personal") {
        const pitch = senderCheck({ ...input, snippet: "Hi Rowan, we build websites for companies like yours. Can we book a short call?" });
        expect(pitch.personalLetter).toBeUndefined();
        expect(capSuggestion({ ...decline, destination: "ohmail/Quarantine", topic: "promotion", spam: true }, pitch))
          .toMatchObject({ destination: "ohmail/Quarantine", spam: true });
      } else if (direct.expected === "family") {
        const newsletter = senderCheck({ ...input, screening: { ...screening, headers: { ...screening.headers, listId: true } } });
        expect(newsletter.personalLetter).toBeUndefined();
        expect(capSuggestion({ ...decline, destination: "ohmail/News", topic: "newsletter" }, newsletter).destination)
          .toBe("ohmail/News");
      }
    }

    const share = (m: EngineMessage) => isRelayShare(m.from.address, m.from.name, m.subject, m.snippet);
    const index = indexConsentRules(decisions);
    const standing = scenario.disabled || scenario.rule === gate ? null : scenario.rule ?? null;
    const result = decideScreener({
      letter, window: cutlineFor(opts), imports: opts.firstImportDoneAt,
      active: readSenderActivity(mail, opts, new Set([own]), index).get(from) === "active",
      relay: mail.some(share), share: share(letter), own: from === own, standing, placed: standing,
      review: scenario.review, personSkip: standing === "INBOX" && !scenario.promoted && !scenario.failed,
    });
    expect(result).toMatchObject({ place, reason });
  });
}

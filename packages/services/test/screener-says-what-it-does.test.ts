import { ScreenerService } from "../src/screener-service.js";
import { pressShare, pressSharer, rememberShare, refuseShare, shareActions } from "./helpers/relay-share-press.js";
import { describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { makeTestDb } from "@trafficflow/db/testing";
import { storeScreenerSuggestion, messageInstances, mailboxFolders, contacts, accounts, folderState, mailboxes, messageBodies, messages, rules, type Tx } from "@trafficflow/db";
import { planChange, commitChange, UNMETERED_STORAGE_CAP, type Change } from "@trafficflow/core";
import { makeDrizzleRepo } from "@trafficflow/core/adapters/drizzle-repo";
import { cutlineCounts } from "../src/consent-cutline.js";
import { heldReleaseGroups, heldReleaseTotal } from "../src/held-release-service.js";
import { materializeMessage, messageRowToDTO } from "../src/dto/materialize.js";
import type { ServiceContext } from "../src/context.js";

/**
 * The server's facts: a letter whose place somebody decided is
 * stated on the wire and is no undecided residence of its sender (the client partition's twin,
 * an admitted answer); a rule group offers only what its pass moves.
 */

const NOW = new Date("2026-10-10T07:00:00.000Z");
const GATE = "ohmail/Screener";

async function world() {
  const db = await makeTestDb();
  const accountId = randomUUID();
  await db.insert(accounts).values({ id: accountId, name: `says-${accountId.slice(0, 8)}` });
  const [mb] = await db.insert(mailboxes).values({
    accountId, provider: "imap", address: `me-${accountId.slice(0, 8)}@ohmail.test`, organizerRole: "organizer",
  }).returning();
  const letter = async (o: { from: string; folder: string; decidedAt?: Date; auth?: string }) => {
    const at = new Date("2026-10-10T06:42:00.000Z");
    const [m] = await db.insert(messages).values({
      accountId, mailboxId: mb!.id, bodyHash: "h", dedupKey: `s:${randomUUID()}`, subject: "the north elevation",
      snippet: "", fromAddress: o.from, senderCheck: "none", authVerdict: o.auth ?? null, date: at, unread: true,
      createdAt: at, nativeLocator: { folder: o.folder, ref: "1:1" },
    }).returning();
    await db.insert(messageBodies).values({ messageId: m!.id, accountId: m!.accountId, text: "", html: null, headers: {} });
    await db.insert(folderState).values({
      messageId: m!.id, accountId: m!.accountId, desiredFolder: o.folder, observedFolder: o.folder, lastSetBy: "us",
      reconcileStatus: "reconciled", conflict: false, decidedAt: o.decidedAt ?? null,
    });
    return m!.id as string;
  };
  const ctx: ServiceContext = { db: db as never, accountId, userId: null, now: () => NOW, requestId: `s-${randomUUID().slice(0, 8)}` };
  return { db, tx: db as unknown as Tx, accountId, mailboxId: mb!.id as string, ctx, letter };
}

describe("a letter whose place somebody decided", () => {
  it.each(["Dropbox", "WeTransfer"] as const)("remembers and revokes just one sharer on %s", async service => {
    const w = await world();
    await rememberShare(w.ctx, w.mailboxId, service);
  });

  it("screens out or files just the selected share as Spam and keeps account mail separate", async () => {
    const w = await world();
    await shareActions(w.ctx, w.mailboxId);
  });

  it("refuses to remember an Adobe share even after letting one in", async () => {
    const w = await world();
    await refuseShare(w.ctx, w.mailboxId);
  });

  it("is stated on the wire, and an undecided letter is not", async () => {
    const w = await world();
    const answer = await w.letter({ from: "b+r31x@answers.example", folder: "INBOX", decidedAt: NOW });
    const plain = await w.letter({ from: "b+r31x@answers.example", folder: "INBOX" });
    const dto = async (id: string) => {
      const [m] = await w.db.select().from(messages).where(eq(messages.id, id));
      const [fs] = await w.db.select().from(folderState).where(eq(folderState.messageId, id));
      return messageRowToDTO(m!, fs, undefined, []);
    };
    expect((await dto(answer)).placeDecided).toBe(true);
    expect("placeDecided" in (await dto(plain))).toBe(false);
  });

  it("is stated for a letter another client filed on arrival, not for the sender's Ohbox letter", async () => {
    const w = await world();
    const from = "piet@people.invalid";
    await w.db.insert(rules).values({ accountId: w.accountId, kind: "sender", match: from, destination: "INBOX", enabled: true, priority: 0, provenance: "promoted" });
    const repo = makeDrizzleRepo(w.db);
    const ingest = async (folder: string, ref: string) => {
      const raw = Buffer.from([`Message-ID: <${ref}@people.invalid>`, `From: ${from}`, "To: me@ohmail.test",
        "Subject: the invoice", "Content-Type: text/plain; charset=utf-8", "", "Attached."].join("\r\n"));
      const change: Change = { type: "create", locator: { folder, ref }, raw, seen: false, internalDate: NOW };
      const plan = await planChange(change, { repo, accountId: w.accountId, mailboxId: w.mailboxId, routing: repo, readerMode: false });
      const { messageId } = await repo.transaction((tx) => commitChange(plan, {
        repo: tx, routing: tx, accountId: w.accountId, mailboxId: w.mailboxId, storageCap: UNMETERED_STORAGE_CAP,
      }));
      return (await materializeMessage(w.db, w.accountId, messageId))!;
    };
    const filed = await ingest("ohmail/News", "5:1");
    expect([filed.folder, filed.placeDecided]).toEqual(["ohmail/News", true]);
    const ohbox = await ingest("INBOX", "1:1");
    expect([ohbox.folder, "placeDecided" in ohbox]).toEqual(["INBOX", false]);
  });

  it("is no undecided residence: an author whose only letter is an admitted answer owes no decision", async () => {
    const w = await world();
    await w.letter({ from: "b+r31x@answers.example", folder: "INBOX", decidedAt: NOW });
    expect((await cutlineCounts(w.ctx, {})).activeUndecidedSenders).toBe(0);
  });

  it("CONTROL: a stranger's INBOX letter nothing decided is still owed a decision", async () => {
    const w = await world();
    await w.letter({ from: "c+fresh@stranger.example", folder: "INBOX" });
    expect((await cutlineCounts(w.ctx, {})).activeUndecidedSenders).toBe(1);
  });
});

describe("a rule group offers what its pass moves", () => {
  const SENDER = "news@letters.example";
  it("an admitting rule's group leaves out a letter whose authentication failed", async () => {
    const w = await world();
    await w.letter({ from: SENDER, folder: GATE });
    await w.letter({ from: SENDER, folder: GATE, auth: "fail" });
    await w.db.insert(rules).values({ accountId: w.accountId, kind: "sender", match: SENDER, destination: "INBOX", enabled: true, priority: 0, provenance: "manual" });
    const groups = await heldReleaseGroups(w.tx, w.accountId);
    expect(groups.map((g) => g.count)).toEqual([1]);
    expect(await heldReleaseTotal(w.tx, w.accountId, groups)).toBe(1);
  });

  it("CONTROL: a denying rule's group counts it, because the pass moves it whatever the verdict", async () => {
    const w = await world();
    await w.letter({ from: SENDER, folder: GATE });
    await w.letter({ from: SENDER, folder: GATE, auth: "fail" });
    await w.db.insert(rules).values({ accountId: w.accountId, kind: "sender", match: SENDER, destination: "ohmail/Screened", enabled: true, priority: 0, provenance: "manual" });
    expect((await heldReleaseGroups(w.tx, w.accountId)).map((g) => g.count)).toEqual([2]);
  });
});

it.each([["yes", "Adobe"], ["no", "Adobe"], ["yes", "Drive"], ["no", "Drive"]] as const)(
    "choosing %s on a share from %s with Reply-To moves only this letter", async (decision, provider) => {
    const w = await world();
    await pressSharer(w.ctx, w.mailboxId, decision, provider);
  });

  it("Let in admits just the chosen share without trusting the service", async () => {
  const w = await world();
  await pressShare(w.ctx, w.mailboxId);
});

it("keeps a relayed document in the queue even after an invoice rule", async () => {
  const w = await world();
  const from = ["notifications", "adobe.com"].join("@");
  const id = await w.letter({ from, folder: GATE, auth: "pass" });
  await w.db.update(messages).set({ fromName: "Sam (via Adobe Acrobat)", unconfirmedHold: true }).where(eq(messages.id, id));
  await w.db.insert(rules).values({
    accountId: w.accountId, kind: "sender", match: from, destination: "INBOX", enabled: true, priority: 0, provenance: "manual",
  });
  const page = await new ScreenerService({}).list(w.ctx);
  expect(page.items.map(row => row.messageId)).toEqual([id]);
  expect(await heldReleaseGroups(w.tx, w.accountId)).toHaveLength(0);
});

it.each(["complete", "empty"])("admitting a direct sender with %s preview text allows their own address", async preview => {
  const w = await world();
  const from = ["new", "unknown.example"].join("@");
  const id = await w.letter({ from, folder: GATE, auth: "pass" });
  const text = "Please read https://" + "acrobat.adobe.com/id/document";
  await w.db.update(messages).set({ snippet: preview === "complete" ? text : "" }).where(eq(messages.id, id));
  await w.db.update(messageBodies).set({ text }).where(eq(messageBodies.messageId, id));
  const result = await new ScreenerService({}).decide(w.ctx, id, { decision: "yes" });
  expect(result.createdRuleId).toBeTruthy();
  expect(await w.db.select().from(rules).where(eq(rules.accountId, w.accountId))).toEqual([
    expect.objectContaining({ match: from, destination: "INBOX" }),
  ]);
});

it("an ordinary sender whose name ends in via still gets an ordinary decision", async () => {
  const w = await world();
  const from = ["billing", "adobe.com"].join("@");
  const id = await w.letter({ from, folder: GATE, auth: "pass" });
  await w.db.update(messages).set({ fromName: "Olivia Smith" }).where(eq(messages.id, id));
  await new ScreenerService({}).decide(w.ctx, id, { decision: "yes" });
  const [state] = await w.db.select().from(folderState).where(eq(folderState.messageId, id));
  expect(state?.desiredFolder).toBe("INBOX");
});

it.each(["yes", "no"] as const)("a direct sender’s %s covers their held document and their next letter", async decision => {
  const w = await world();
  const from = ["new", "studio.example"].join("@");
  const share = await w.letter({ from, folder: GATE, auth: "pass" });
  await storeScreenerSuggestion(w.tx, { accountId: w.accountId, messageId: share, destination: "INBOX",
    confidence: 0.5, spam: false, rationale: "", senderReason: "share_link" });
  const normal = await w.letter({ from, folder: GATE, auth: "pass" });
  const svc = new ScreenerService({});
  await svc.decide(w.ctx, decision === "yes" ? normal : share, { decision, applyRetro: false });
  const destination = decision === "yes" ? "INBOX" : "ohmail/Screened";
  const rows = await w.db.select().from(folderState).where(eq(folderState.accountId, w.accountId));
  expect(rows.map(row => row.desiredFolder)).toEqual([destination, destination]);
  expect(await w.db.select().from(rules)).toEqual([expect.objectContaining({ match: from, destination })]);
  expect((await svc.list(w.ctx)).items).toHaveLength(0);
  expect(await heldReleaseGroups(w.tx, w.accountId)).toHaveLength(0);
});

it("requires a Sent copy for Drive admission and never uses a contact name or Adobe Reply-To", async () => {
  const w = await world();
  const address = ["alex", "design.example"].join("@");
  const drive = ["drive-shares-dm-noreply", "google.com"].join("@");
  const adobe = ["message", "adobe.com"].join("@");
  const repo = makeDrizzleRepo(w.db);
  const arrival = async (from: string, reply: boolean) => {
    const raw = Buffer.from([
      "From: Alex Test via " + (from === drive ? "Google Drive" : "Adobe Acrobat") + " <" + from + ">",
      ...(reply ? ["Reply-To: " + address] : []),
      "Authentication-Results: mx.example; dmarc=pass",
      "Subject: Shared plans", "", "Please review.",
    ].join("\r\n"));
    const plan = await planChange({ type: "create", locator: { folder: "INBOX", ref: "1:8" }, raw }, {
      repo, accountId: w.accountId, mailboxId: w.mailboxId, trustedAuthservIds: new Set(["mx.example"]),
    });
    return plan.new?.desired;
  };
  await w.db.insert(contacts).values({ accountId: w.accountId, address, name: "Alex Test", source: "person" });
  expect.soft(await arrival(adobe, false)).toBe(GATE);
  expect.soft(await arrival(drive, true)).toBe(GATE);
  await w.db.delete(contacts).where(eq(contacts.accountId, w.accountId));
  const sent = await w.letter({ from: ["me", "ohmail.test"].join("@"), folder: "Sent" });
  await w.db.update(mailboxes).set({ createdAt: new Date(0) }).where(eq(mailboxes.id, w.mailboxId));
  await w.db.update(messages).set({ toAddresses: [{ address, name: null }] }).where(eq(messages.id, sent));
  await w.db.insert(mailboxFolders).values({ mailboxId: w.mailboxId, accountId: w.accountId, folder: "Sent", uidvalidity: 7n, uidnext: 9n });
  await w.db.insert(messageInstances).values({
    accountId: w.accountId, mailboxId: w.mailboxId, messageId: sent, folder: "Sent", uidvalidity: 7n, uid: 1, isPrimary: true,
  });
  expect.soft(await arrival(drive, true)).toBe("INBOX");
  expect.soft(await arrival(adobe, true)).toBe(GATE);
  await w.db.insert(contacts).values({ accountId: w.accountId, address, name: "Alex Test", source: "person" });
  await w.db.insert(contacts).values({ accountId: w.accountId, address: ["other", "design.example"].join("@"), name: "Alex Test", source: "person" });
  expect.soft(await arrival(drive, false)).toBe(GATE);
});

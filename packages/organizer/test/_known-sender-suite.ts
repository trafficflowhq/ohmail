import { beforeAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import {
  accountSettings,
  accounts,
  attachments,
  changeLog,
  contacts,
  folderState,
  mailboxFolders,
  mailboxes,
  messageBodies,
  messageInstances,
  messages,
  rules,
  threads,
  type Tx,
} from "@trafficflow/db";
import { makeDrizzleRepo } from "@trafficflow/core/adapters/drizzle-repo";
import { commitChange, planChange, UNMETERED_STORAGE_CAP, type Change } from "@trafficflow/core/mail";
import { releaseKnownAtGate, screenerCorrespondentRetroPass } from "../src/screener-correspondent-retro.js";

/**
 * A CONVERSATION THE PERSON TOOK PART IN IS NEVER SCREENED, AND WHOM THEY WROTE TO OR KEPT IS KNOWN
 * (owner, 21 Dec 2026: "he's already in my ohbox and I have a running thread. solve this at the core"),
 * over a real store: PGlite or the device's SQLite by `makeTestDb`, real Postgres by the `.pg` twin.
 * The report: four letters from one person, three answers, all before the consent point moved (here the
 * mailbox added again; a Sent review answered again moves it alike), no rule and no contact, and their
 * next reply in the same conversation waited.
 * The gate through the real repository and the retro's release of a letter already held; the walk over
 * the account's history is `_known-sender-walk-suite.ts`. Every name and address is invented; every read
 * is scoped to the world's own account.
 */

const SCREENER = "ohmail/Screener";
const PROVIDER: ReadonlySet<string> = new Set(["mx.own.invalid"]);
export const day = (month: number, date: number): Date => new Date(Date.UTC(2026, month, date, 9));
export const CONNECTED = day(9, 1);
/** The mailbox added again: its consent point moved past the whole running conversation. */
const READDED = day(11, 19);
/** A Sent review answered: older recipients it could have shown keep its answer. */
export const ANSWERED = day(11, 20);
export const TODAY = day(11, 21);

export interface World {
  accountId: string;
  mailboxId: string;
  me: string;
}

export type Auth = "pass" | "fail" | "none";

/** The world every case builds on, over the suite's store: an account, its mailbox and its letters. */
export function knownSenderKit(store: () => Tx) {
  let uid = 1;
  async function newWorld(
    opts: { connected?: Date; answered?: Date | null; consented?: boolean } = {},
  ): Promise<World> {
    const accountId = randomUUID();
    const me = `pia-${accountId.slice(0, 8)}@own.invalid`;
    await store()
      .insert(accounts)
      .values({ id: accountId, name: `known-${accountId.slice(0, 8)}` });
    const [mb] = await store()
      .insert(mailboxes)
      .values({
        accountId,
        provider: "imap",
        address: me,
        status: "connected",
        createdAt: opts.connected ?? READDED,
        ...(opts.consented ? { organizeConsentedAt: CONNECTED } : {}),
      })
      .returning();
    await store()
      .insert(mailboxFolders)
      .values({ mailboxId: mb!.id, accountId, folder: "Sent", uidvalidity: 7n, uidnext: 100n });
    await store()
      .insert(accountSettings)
      .values({
        accountId,
        screeningScope: "all_time",
        ...(opts.answered ? { seedConfirmedAt: opts.answered } : {}),
      });
    return { accountId, mailboxId: mb!.id, me };
  }

  const known = async (w: World): Promise<Map<string, string | null>> =>
    new Map(
      (
        await store()
          .select({ a: contacts.address, s: contacts.source })
          .from(contacts)
          .where(eq(contacts.accountId, w.accountId))
      ).map((r) => [r.a, r.s ?? null]),
    );
  const desiredOf = async (id: string): Promise<string> =>
    (await store().select().from(folderState).where(eq(folderState.messageId, id)).limit(1))[0]!
      .desiredFolder;

  async function thread(w: World): Promise<string> {
    const [t] = await store()
      .insert(threads)
      .values({ accountId: w.accountId, subject: "the orchard lease" })
      .returning();
    return t!.id;
  }

  /** One stored letter, as ingest stores it, at a locator of its own. */
  async function insertLetter(
    w: World,
    o: {
      from: string;
      folder: string;
      at: Date;
      to?: string[];
      threadId?: string;
      auth?: Auth;
      decided?: boolean;
      headers?: Record<string, string[]>;
      messageId?: string;
      uidvalidity?: bigint;
      subject?: string;
      /** The `Date:` its sender wrote, where it is not when the letter arrived. */
      dated?: Date;
      /** The stored type of each part, as ingest writes it. */
      parts?: string[];
      goneFromServer?: boolean;
    },
  ): Promise<string> {
    const at = uid++;
    const uidvalidity = o.uidvalidity ?? (o.folder === "Sent" ? 7n : o.folder === "INBOX" ? 9n : 11n);
    const [m] = await store()
      .insert(messages)
      .values({
        accountId: w.accountId,
        mailboxId: w.mailboxId,
        bodyHash: "h",
        dedupKey: `k:${randomUUID()}`,
        subject: o.subject ?? "Re: the orchard lease",
        fromAddress: o.from,
        messageIdHeader: o.messageId ?? `${randomUUID()}@stored.invalid`,
        date: o.dated ?? o.at,
        arrivedAt: o.at,
        createdAt: o.at,
        toAddresses: (o.to ?? [w.me]).map((address) => ({ name: null, address })),
        ccAddresses: [],
        nativeLocator: { folder: o.folder, ref: `${uidvalidity}:${at}` },
        ...(o.threadId ? { threadId: o.threadId } : {}),
        ...(o.auth && o.auth !== "none" ? { authVerdict: o.auth } : {}),
        ...(o.goneFromServer ? { serverMissingAt: o.at } : {}),
      })
      .returning();
    for (const contentType of o.parts ?? [])
      await store()
        .insert(attachments)
        .values({ accountId: w.accountId, messageId: m!.id, contentType, createdAt: o.at });
    await store().insert(messageInstances).values({
      accountId: w.accountId,
      mailboxId: w.mailboxId,
      messageId: m!.id,
      folder: o.folder,
      uidvalidity,
      uid: at,
      isPrimary: true,
    });
    await store()
      .insert(folderState)
      .values({
        messageId: m!.id,
        accountId: w.accountId,
        desiredFolder: o.folder,
        observedFolder: o.folder,
        lastSetBy: "us",
        reconcileStatus: "reconciled",
        conflict: false,
        ...(o.decided ? { decidedAt: o.at } : {}),
      });
    await store()
      .insert(messageBodies)
      .values({
        messageId: m!.id,
        accountId: w.accountId,
        text: "Thursday works.",
        headers: o.headers ?? {},
      });
    return m!.id;
  }
  return { newWorld, known, desiredOf, thread, insertLetter, nextUid: () => uid++ };
}

export function defineKnownSenderSuite(label: string, openDb: () => Promise<Tx>): void {
  describe(`${label} — a conversation the person took part in is never screened`, () => {
    let db: Tx;
    beforeAll(async () => {
      db = await openDb();
    }, 120_000);
    const { newWorld, known, desiredOf, insertLetter, thread, nextUid } = knownSenderKit(() => db);

    function eml(o: {
      from: string;
      to: string;
      cc?: string;
      messageId: string;
      inReplyTo?: string;
      references?: readonly string[];
      auth?: Auth;
    }): Buffer {
      const domain = o.from.slice(o.from.indexOf("@") + 1);
      const auth = o.auth ?? "none";
      return Buffer.from(
        [
          ...(auth === "none"
            ? []
            : [
                `Authentication-Results: mx.own.invalid; dkim=${auth} header.d=${domain}; dmarc=${auth} header.from=${domain}`,
              ]),
          `Message-ID: <${o.messageId}>`,
          `From: ${o.from}`,
          `To: ${o.to}`,
          ...(o.cc ? [`Cc: ${o.cc}`] : []),
          "Subject: Re: the orchard lease",
          ...(o.inReplyTo ? [`In-Reply-To: <${o.inReplyTo}>`] : []),
          ...(o.references && o.references.length > 0
            ? [`References: ${o.references.map((r) => `<${r}>`).join(" ")}`]
            : []),
          "Content-Type: text/plain; charset=utf-8",
          "",
          "The second page reads well now.",
        ].join("\r\n"),
      );
    }

    /** One letter through the real gate and commit, as a sync cycle ingests it. */
    async function ingest(w: World, change: Change) {
      const repo = makeDrizzleRepo(db as never);
      const correspondenceSince = (await repo.correspondenceSince(w.accountId, w.mailboxId)) ?? undefined;
      const plan = await planChange(change, {
        repo,
        accountId: w.accountId,
        mailboxId: w.mailboxId,
        readerMode: false,
        trustedAuthservIds: PROVIDER,
        ...(correspondenceSince ? { correspondenceSince } : {}),
      });
      const res = await repo.transaction((tx) =>
        commitChange(plan, {
          repo: tx,
          accountId: w.accountId,
          mailboxId: w.mailboxId,
          storageCap: UNMETERED_STORAGE_CAP,
        }),
      );
      return { plan, messageId: res.messageId };
    }
    const sentChange = (raw: Buffer, at: Date): Change => ({
      type: "create",
      locator: { folder: "Sent", ref: `7:${nextUid()}` },
      raw,
      seen: true,
      ownAuthored: true,
      internalDate: at,
    });
    const inboxChange = (raw: Buffer, at: Date, passive = false): Change => ({
      type: "create",
      locator: { folder: "INBOX", ref: `9:${nextUid()}` },
      raw,
      seen: false,
      internalDate: at,
      ...(passive ? { passive } : {}),
    });

    /** Four letters from the correspondent and three answers, before the consent point; nothing taught. */
    async function runningConversation(
      w: World,
      them: string,
    ): Promise<{ chain: string[]; threadId: string }> {
      const chain: string[] = [];
      const dates = [day(10, 16), day(10, 17), day(10, 24), day(10, 25), day(11, 2), day(11, 3), day(11, 10)];
      let threadId = "";
      for (let i = 0; i < dates.length; i++) {
        const ours = i % 2 === 1;
        const id = `${ours ? "s" : "m"}${i}-${w.accountId.slice(0, 8)}@${ours ? "own" : "orchard"}.invalid`;
        const raw = eml({
          from: ours ? w.me : them,
          to: ours ? them : w.me,
          messageId: id,
          auth: ours ? "none" : "pass",
          ...(chain.length > 0 ? { inReplyTo: chain.at(-1)!, references: [...chain] } : {}),
        });
        // Their letters reached the Ohbox by an older path that taught nothing: kept where they arrived.
        const { messageId } = await ingest(
          w,
          ours ? sentChange(raw, dates[i]!) : inboxChange(raw, dates[i]!, true),
        );
        chain.push(id);
        const [row] = await db
          .select({ threadId: messages.threadId })
          .from(messages)
          .where(eq(messages.id, messageId))
          .limit(1);
        threadId = row!.threadId!;
      }
      return { chain, threadId };
    }
    describe("the gate", () => {
      it("the report: the correspondent's next reply in the running conversation reaches the Ohbox, and they are known", async () => {
        const w = await newWorld();
        const them = "mara.lindqvist@orchard.invalid";
        const { chain, threadId } = await runningConversation(w, them);
        expect((await known(w)).has(them), "premise: no contact").toBe(false);
        expect(
          await db.select().from(rules).where(eq(rules.accountId, w.accountId)),
          "premise: no rule",
        ).toEqual([]);

        const { plan, messageId } = await ingest(
          w,
          inboxChange(
            eml({
              from: them,
              to: w.me,
              messageId: `m7-${w.accountId.slice(0, 8)}@orchard.invalid`,
              inReplyTo: chain.at(-1)!,
              references: chain,
              auth: "pass",
            }),
            TODAY,
          ),
        );
        expect(plan.new!.desired, "never screened").toBe("INBOX");
        expect(await desiredOf(messageId)).toBe("INBOX");
        const [row] = await db
          .select({ threadId: messages.threadId })
          .from(messages)
          .where(eq(messages.id, messageId))
          .limit(1);
        expect(row!.threadId, "into the same conversation").toBe(threadId);
        expect((await known(w)).get(them), "a person's contact, account-wide").toBe("person");
      });

      it("a reply naming only their own earlier letter is asked about its conversation: admitted with their provider's pass", async () => {
        const w = await newWorld();
        const them = "mara.lindqvist@orchard.invalid";
        const { chain } = await runningConversation(w, them);
        const { plan } = await ingest(
          w,
          inboxChange(
            eml({
              from: them,
              to: w.me,
              messageId: `m8-${w.accountId.slice(0, 8)}@orchard.invalid`,
              inReplyTo: chain.at(-1)!,
              references: [chain.at(-1)!],
              auth: "pass",
            }),
            TODAY,
          ),
        );
        expect(plan.new!.desired).toBe("INBOX");
        expect((await known(w)).get(them)).toBe("person");
      });

      it("CONTROL: without the provider's pass the same reply waits; a failed check waits though it names the person's reply", async () => {
        const w = await newWorld();
        const them = "mara.lindqvist@orchard.invalid";
        const { chain } = await runningConversation(w, them);
        const unverified = await ingest(
          w,
          inboxChange(
            eml({
              from: them,
              to: w.me,
              messageId: `m9-${w.accountId.slice(0, 8)}@orchard.invalid`,
              inReplyTo: chain.at(-1)!,
              references: [chain.at(-1)!],
              auth: "none",
            }),
            TODAY,
          ),
        );
        expect(unverified.plan.new!.desired).toBe(SCREENER);
        const forged = await ingest(
          w,
          inboxChange(
            eml({
              from: them,
              to: w.me,
              messageId: `f1-${w.accountId.slice(0, 8)}@orchard.invalid`,
              inReplyTo: chain.at(-2)!,
              references: chain,
              auth: "fail",
            }),
            TODAY,
          ),
        );
        expect(forged.plan.new!.desired).toBe(SCREENER);
        expect((await known(w)).has(them)).toBe(false);
      });

      it("CONTROL: somebody the person never wrote to, replying to the correspondent's letter alone, waits", async () => {
        const w = await newWorld();
        const { chain } = await runningConversation(w, "mara.lindqvist@orchard.invalid");
        const stranger = "jonas.brandt@elsewhere.invalid";
        const { plan } = await ingest(
          w,
          inboxChange(
            eml({
              from: stranger,
              to: w.me,
              messageId: `x1-${w.accountId.slice(0, 8)}@elsewhere.invalid`,
              inReplyTo: chain.at(-1)!,
              references: [chain.at(-1)!],
              auth: "pass",
            }),
            TODAY,
          ),
        );
        expect(plan.new!.desired).toBe(SCREENER);
        expect((await known(w)).has(stranger)).toBe(false);
      });

      it("CONTROL: a forged letter from the person's own address, its pass lent by shared SPF, admits nobody", async () => {
        const w = await newWorld();
        const stranger = "lena.vogt@elsewhere.invalid";
        const forged = `f1-${w.accountId.slice(0, 8)}@own.invalid`;
        // From the person, To the person, Cc the stranger, verified — and never in any Sent folder.
        await ingest(
          w,
          inboxChange(
            eml({ from: w.me, to: w.me, cc: stranger, messageId: forged, auth: "pass" }),
            day(11, 18),
          ),
        );
        const { plan } = await ingest(
          w,
          inboxChange(
            eml({
              from: stranger,
              to: w.me,
              messageId: `x2-${w.accountId.slice(0, 8)}@elsewhere.invalid`,
              inReplyTo: forged,
              references: [forged],
              auth: "pass",
            }),
            TODAY,
          ),
        );
        expect(plan.new!.desired).toBe(SCREENER);
        expect((await known(w)).has(stranger), "nothing taught").toBe(false);
      });

      it("CONTROL: a stranger the person's older letter never named, answering it with a Cc to its recipient, waits", async () => {
        const w = await newWorld();
        const them = "mara.lindqvist@orchard.invalid";
        const { chain } = await runningConversation(w, them);
        const stranger = "lena.vogt@elsewhere.invalid";
        const own = chain.at(-2)!; // the person's last answer, from before the consent point
        const { plan } = await ingest(
          w,
          inboxChange(
            eml({
              from: stranger,
              to: w.me,
              cc: them,
              messageId: `x3-${w.accountId.slice(0, 8)}@elsewhere.invalid`,
              inReplyTo: own,
              references: [own],
              auth: "pass",
            }),
            TODAY,
          ),
        );
        expect(
          plan.new!.desired,
          "an old letter's id travels; its recipients are no tie for a stranger",
        ).toBe(SCREENER);
        expect(plan.new!.threadAdmission).toBeUndefined();
        expect((await known(w)).has(stranger)).toBe(false);
      });

      it("CONTROL: a reply into another account's conversation finds nothing there", async () => {
        const a = await newWorld();
        const them = "mara.lindqvist@orchard.invalid";
        const { chain } = await runningConversation(a, them);
        const b = await newWorld();
        const { plan } = await ingest(
          b,
          inboxChange(
            eml({
              from: them,
              to: b.me,
              messageId: `m10-${b.accountId.slice(0, 8)}@orchard.invalid`,
              inReplyTo: chain.at(-1)!,
              references: chain,
              auth: "pass",
            }),
            TODAY,
          ),
        );
        expect(plan.new!.desired).toBe(SCREENER);
        expect((await known(b)).has(them)).toBe(false);
      });
    });

    describe("the retro, for a letter held before", () => {
      it("a held letter in the conversation, verified and naming only their own letter, goes to the Ohbox and teaches them", async () => {
        const w = await newWorld();
        const them = "mara.lindqvist@orchard.invalid";
        const { chain, threadId } = await runningConversation(w, them);
        const held = await insertLetter(w, {
          from: them,
          folder: SCREENER,
          threadId,
          auth: "pass",
          at: day(11, 21),
          headers: { "in-reply-to": [`<${chain.at(-1)!}>`] },
        });
        const unverified = await insertLetter(w, {
          from: "otto.berg@orchard.invalid",
          folder: SCREENER,
          threadId,
          auth: "none",
          at: day(11, 21),
          headers: { "in-reply-to": [`<${chain.at(-1)!}>`] },
        });
        await screenerCorrespondentRetroPass(db, { accountId: w.accountId, now: () => TODAY });
        expect(await desiredOf(held)).toBe("INBOX");
        expect((await known(w)).get(them)).toBe("person");
        expect(await desiredOf(unverified), "CONTROL: nobody wrote to them, nor is the letter verified").toBe(
          SCREENER,
        );
      });

      it("the releases still count when the history walk fails, and the fault is reported", async () => {
        const w = await newWorld();
        const them = "mara.lindqvist@orchard.invalid";
        const { chain, threadId } = await runningConversation(w, them);
        const held = await insertLetter(w, {
          from: them,
          folder: SCREENER,
          threadId,
          auth: "pass",
          at: day(11, 21),
          headers: { "in-reply-to": [`<${chain.at(-1)!}>`] },
        });
        const faults: unknown[] = [];
        const r = await screenerCorrespondentRetroPass(db, {
          accountId: w.accountId,
          now: () => TODAY,
          noteFault: (err) => faults.push(err),
          walk: async () => {
            throw new Error("statement timeout");
          },
        });
        expect(r.released).toBeGreaterThan(0);
        expect(await desiredOf(held)).toBe("INBOX");
        expect(faults).toHaveLength(1);
      });

      it("a sender held in many conversations takes no other sender's place in the read", async () => {
        const w = await newWorld();
        const them = "mara.lindqvist@orchard.invalid";
        const { chain, threadId } = await runningConversation(w, them);
        // Ahead of her by name and by count: sixty conversations of a stranger's, all held.
        for (let n = 0; n < 60; n++) {
          await insertLetter(w, {
            from: "aaron.many@elsewhere.invalid",
            folder: SCREENER,
            threadId: await thread(w),
            auth: "pass",
            at: day(11, 20),
          });
        }
        const held = await insertLetter(w, {
          from: them,
          folder: SCREENER,
          threadId,
          auth: "pass",
          at: day(11, 21),
          headers: { "in-reply-to": [`<${chain.at(-1)!}>`] },
        });
        await screenerCorrespondentRetroPass(db, { accountId: w.accountId, now: () => TODAY });
        expect(await desiredOf(held)).toBe("INBOX");
      });
    });

    describe("the held letters of somebody who is known by now", () => {
      const them = "mara.lindqvist@orchard.invalid";
      const moves = async (id: string): Promise<number> =>
        (
          await db
            .select({ op: changeLog.op })
            .from(changeLog)
            .where(and(eq(changeLog.entityId, id), eq(changeLog.op, "move")))
        ).length;

      it("go to the Ohbox once history has taught who wrote them; every other held letter stays", async () => {
        const w = await newWorld({ consented: true });
        await insertLetter(w, { from: w.me, to: [them], folder: "Sent", at: day(3, 4) });
        const at = day(11, 20);
        const hers = await insertLetter(w, { from: them, folder: SCREENER, at });
        const byHand = await insertLetter(w, { from: them, folder: SCREENER, at, decided: true });
        const elsewhere = await insertLetter(w, { from: them, folder: SCREENER, at });
        await db
          .update(folderState)
          .set({ lastSetBy: "external" })
          .where(eq(folderState.messageId, elsewhere));
        const forged = await insertLetter(w, { from: them, folder: SCREENER, at, auth: "fail" });
        const stranger = await insertLetter(w, { from: "nobody@elsewhere.invalid", folder: SCREENER, at });
        const guess = "shop@elsewhere.invalid";
        await db.insert(contacts).values({ accountId: w.accountId, address: guess, source: "inferred" });
        const guessed = await insertLetter(w, { from: guess, folder: SCREENER, at });

        await screenerCorrespondentRetroPass(db, { accountId: w.accountId, now: () => TODAY });
        expect((await known(w)).get(them)).toBe("person");
        expect(await desiredOf(hers)).toBe("INBOX");
        for (const [id, why] of [
          [byHand, "the person placed it there"],
          [elsewhere, "another mail program moved it there"],
          [forged, "its provider says it is not hers"],
          [stranger, "nobody wrote to them"],
          [guessed, "only an automatic pass knows them"],
        ] as const)
          expect(await desiredOf(id), why).toBe(SCREENER);
        await screenerCorrespondentRetroPass(db, { accountId: w.accountId, now: () => TODAY });
        expect(await moves(hers), "moved once, never again").toBe(1);
      });

      it("an automatic answer makes nobody known, and lets nobody in who was known through one alone", async () => {
        const w = await newWorld({ consented: true });
        const held = new Map<string, string>();
        const answers = {
          invited: { parts: ["text/plain", "text/calendar; method=REPLY"] },
          countered: { parts: ["text/calendar; method=COUNTER"] },
          receipt: {
            headers: { "content-type": ["multipart/report; report-type=disposition-notification"] },
          },
          away: { headers: { "auto-submitted": ["auto-replied"] } },
        };
        // Sent before the consent point (the history walk's question) and after it (the pass's own).
        for (const [n, at] of [day(3, 4), day(11, 20)].entries()) {
          for (const [kind, o] of Object.entries(answers)) {
            const stranger = `${kind}.${n}@stranger.invalid`;
            await insertLetter(w, { from: w.me, to: [stranger], folder: "Sent", at, ...o });
            held.set(stranger, await insertLetter(w, { from: stranger, folder: SCREENER, at: day(11, 20) }));
          }
        }
        const pass = () => screenerCorrespondentRetroPass(db, { accountId: w.accountId, now: () => TODAY });
        await pass();
        expect([...(await known(w)).keys()]).toEqual([]);
        for (const [who, id] of held) expect(await desiredOf(id), who).toBe(SCREENER);

        // An earlier version made contacts of them. Whoever the person also wrote to, or placed, is known.
        for (const address of held.keys())
          await db.insert(contacts).values({ accountId: w.accountId, address, source: "person" });
        await insertLetter(w, {
          from: w.me,
          to: ["invited.0@stranger.invalid"],
          folder: "Sent",
          at: day(4, 1),
        });
        await insertLetter(w, {
          from: "receipt.0@stranger.invalid",
          folder: "INBOX",
          auth: "pass",
          decided: true,
          at: day(11, 2),
        });
        await pass();
        for (const [who, id] of held)
          expect(await desiredOf(id), who).toBe(
            ["invited.0@stranger.invalid", "receipt.0@stranger.invalid"].includes(who) ? "INBOX" : SCREENER,
          );
      });

      it("bring back what the Ohbox shows, and leave what History shows where it is", async () => {
        const w = await newWorld({ consented: true });
        await db
          .update(accountSettings)
          .set({ screeningScope: "window", dormancyDays: 90, screeningBaselineAt: TODAY })
          .where(eq(accountSettings.accountId, w.accountId));
        await db
          .update(mailboxes)
          .set({ initialImportCompletedAt: day(11, 1) })
          .where(eq(mailboxes.id, w.mailboxId));
        await db.insert(contacts).values({ accountId: w.accountId, address: them, source: "person" });
        const recent = await insertLetter(w, { from: them, folder: SCREENER, at: day(11, 1) });
        const oldDate = await insertLetter(w, {
          from: them,
          folder: SCREENER,
          at: day(11, 5),
          dated: day(2, 1),
        });
        const old = await insertLetter(w, { from: them, folder: SCREENER, at: day(2, 1) });
        await releaseKnownAtGate(db, { accountId: w.accountId, now: TODAY });
        expect(await desiredOf(recent)).toBe("INBOX");
        expect(await desiredOf(oldDate), "it arrived inside the window").toBe("INBOX");
        expect(await desiredOf(old), "unread, and long before the window").toBe(SCREENER);
      });

      it("go where the gate files them today, the newest first, and never one gone from the server", async () => {
        const w = await newWorld({ consented: true });
        await db.insert(contacts).values({ accountId: w.accountId, address: them, source: "person" });
        const list = { "list-unsubscribe": ["<mailto:off@orchard.invalid>"] };
        const letter = await insertLetter(w, { from: them, folder: SCREENER, at: day(11, 10) });
        const news = await insertLetter(w, { from: them, folder: SCREENER, at: day(11, 12), headers: list });
        const receipt = await insertLetter(w, {
          from: them,
          folder: SCREENER,
          at: day(11, 11),
          headers: list,
          subject: "Your receipt",
        });
        const gone = await insertLetter(w, {
          from: them,
          folder: SCREENER,
          at: day(11, 13),
          goneFromServer: true,
        });
        await releaseKnownAtGate(db, { accountId: w.accountId, now: TODAY, limit: 2 });
        expect(await desiredOf(letter), "the oldest waits for the next step").toBe(SCREENER);
        await releaseKnownAtGate(db, { accountId: w.accountId, now: TODAY, limit: 2 });
        expect([
          await desiredOf(letter),
          await desiredOf(news),
          await desiredOf(receipt),
          await desiredOf(gone),
        ]).toEqual(["INBOX", "ohmail/News", "ohmail/Receipts", SCREENER]);
      });

      it("stay where a rule about a header says the Screener, and are not counted as let in", async () => {
        const w = await newWorld({ consented: true });
        await db.insert(contacts).values({ accountId: w.accountId, address: them, source: "person" });
        await db.insert(rules).values({
          accountId: w.accountId,
          kind: "header",
          match: "list-unsubscribe",
          destination: SCREENER,
          provenance: "manual",
          enabled: true,
        });
        const held = await insertLetter(w, {
          from: them,
          folder: SCREENER,
          at: day(11, 20),
          headers: { "list-unsubscribe": ["<mailto:off@orchard.invalid>"] },
        });
        expect(await releaseKnownAtGate(db, { accountId: w.accountId, now: TODAY, limit: 1 })).toEqual({
          released: 0,
          more: false,
        });
        expect(await desiredOf(held)).toBe(SCREENER);
      });

      it("a sender the person screened out is let in by no contact, whenever the rule came", async () => {
        const w = await newWorld({ consented: true });
        await db.insert(contacts).values({ accountId: w.accountId, address: them, source: "person" });
        const held = await insertLetter(w, { from: them, folder: SCREENER, at: day(11, 20) });
        const [rule] = await db
          .insert(rules)
          .values({
            accountId: w.accountId,
            kind: "sender",
            match: them,
            destination: "ohmail/Screened",
            provenance: "promoted",
            enabled: true,
            personDecidedAt: TODAY,
          })
          .returning();
        expect(await releaseKnownAtGate(db, { accountId: w.accountId, now: TODAY })).toEqual({
          released: 0,
          more: false,
        });
        expect(await desiredOf(held)).toBe(SCREENER);
        await db.update(rules).set({ enabled: false }).where(eq(rules.id, rule!.id));
        await releaseKnownAtGate(db, { accountId: w.accountId, now: TODAY });
        expect(await desiredOf(held), "CONTROL: the rule kept it").toBe("INBOX");
      });

      it("goes in small steps, and goes on where a stop left it", async () => {
        const w = await newWorld({ consented: true });
        await db.insert(contacts).values({ accountId: w.accountId, address: them, source: "person" });
        const ids: string[] = [];
        for (let n = 0; n < 5; n++)
          ids.push(await insertLetter(w, { from: them, folder: SCREENER, at: day(11, 10 + n) }));
        const off = await screenerCorrespondentRetroPass(db, {
          accountId: w.accountId,
          now: () => TODAY,
          returnKnown: false,
        });
        expect(off, "switched off, nothing is let in").toMatchObject({ released: 0, knownOwed: false });
        const first = await screenerCorrespondentRetroPass(db, {
          accountId: w.accountId,
          now: () => TODAY,
          knownBatch: 2,
        });
        expect(first).toMatchObject({ released: 2, knownOwed: true });
        const step = (): Promise<{ released: number; more: boolean }> =>
          releaseKnownAtGate(db, { accountId: w.accountId, now: TODAY, limit: 2 });
        expect([await step(), await step(), await step()]).toEqual([
          { released: 2, more: true },
          { released: 1, more: false },
          { released: 0, more: false },
        ]);
        for (const id of ids) expect([await desiredOf(id), await moves(id)]).toEqual(["INBOX", 1]);
      });
    });
  });
}

import { beforeAll, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import {
  accountPass,
  auditAction,
  auditLog,
  readPassProgress,
  recordRuleRemovals,
  rules,
  type Tx,
} from "@trafficflow/db";
import { knownSenderBackfill, KNOWN_SENDER_REWALK_MS } from "../src/known-sender-backfill.js";
import { makeDrizzleRepo } from "@trafficflow/core/adapters/drizzle-repo";
import { ANSWERED, CONNECTED, day, knownSenderKit, TODAY } from "./_known-sender-suite.js";

/**
 * THE WALK OVER THE ACCOUNT'S HISTORY (owner, 21 Dec 2026: "he's already in my ohbox and I have a running
 * thread"): whom the person wrote to, and whom they placed in the Ohbox, become known once, in pages,
 * and nobody else does — never a sender the person screened out, a removed rule, a placement nobody
 * verified, or an answer let in for itself alone. Every name and address is invented.
 */
export function defineKnownSenderWalkSuite(label: string, openDb: () => Promise<Tx>): void {
  describe(`${label} — whom the account already knows, from its history`, () => {
    let db: Tx;
    beforeAll(async () => {
      db = await openDb();
    }, 120_000);
    const { newWorld, known, thread, insertLetter } = knownSenderKit(() => db);

    describe("the walk over the account's history", () => {
      it("teaches whom the person wrote to and placed in the Ohbox, and nobody else", async () => {
        const w = await newWorld({ connected: CONNECTED, consented: true });
        const t1 = await thread(w);
        // Written to after the consent point, and before it (the history rule: consent given, no review answered).
        await insertLetter(w, {
          from: w.me,
          folder: "Sent",
          to: ["ada.keller@written.invalid"],
          at: day(11, 1),
        });
        await insertLetter(w, { from: w.me, folder: "Sent", to: ["bo.ruf@written.invalid"], at: day(8, 1) });
        // A machine's answer and a mass mailing teach nothing.
        await insertLetter(w, {
          from: w.me,
          folder: "Sent",
          to: ["ooo@written.invalid"],
          at: day(11, 1),
          headers: { "auto-submitted": ["auto-replied"] },
        });
        // Placed in the Ohbox by the person, verified.
        await insertLetter(w, {
          from: "cleo.wirth@kept.invalid",
          folder: "INBOX",
          auth: "pass",
          decided: true,
          at: day(11, 2),
        });
        // A conversation partner: the person wrote to them on that thread.
        await insertLetter(w, {
          from: "dana.frey@thread.invalid",
          folder: "INBOX",
          auth: "pass",
          threadId: t1,
          at: day(11, 3),
        });
        await insertLetter(w, {
          from: w.me,
          folder: "Sent",
          to: ["dana.frey@thread.invalid"],
          threadId: t1,
          at: day(8, 3),
          auth: "pass",
        });
        // Never: a placement nobody verified, an answer let in for itself alone, a screened-out sender, a removed rule.
        await insertLetter(w, {
          from: "eli.forged@kept.invalid",
          folder: "INBOX",
          auth: "none",
          decided: true,
          at: day(11, 2),
        });
        // An answer let in for itself alone: it cites the person's letter to somebody else. Its admission
        // record is gone (pruned after a year, or never written by an older build): the letter says it all.
        await insertLetter(w, {
          from: w.me,
          folder: "Sent",
          to: ["kim.boss@kept.invalid"],
          at: day(10, 30),
          messageId: "to-kim@own.invalid",
        });
        await insertLetter(w, {
          from: "fay.alias@kept.invalid",
          folder: "INBOX",
          auth: "pass",
          decided: true,
          at: day(11, 2),
          headers: { "in-reply-to": ["<to-kim@own.invalid>"] },
        });
        await insertLetter(w, {
          from: "gus.spam@kept.invalid",
          folder: "INBOX",
          auth: "pass",
          decided: true,
          at: day(11, 2),
        });
        await db.insert(rules).values({
          accountId: w.accountId,
          kind: "sender",
          match: "gus.spam@kept.invalid",
          destination: "ohmail/Quarantine",
          provenance: "manual",
        });
        await insertLetter(w, {
          from: "hal.gone@kept.invalid",
          folder: "INBOX",
          auth: "pass",
          decided: true,
          at: day(11, 2),
        });
        await recordRuleRemovals(
          db,
          w.accountId,
          [{ kind: "sender", match: "hal.gone@kept.invalid" }],
          day(11, 5),
        );
        await insertLetter(w, { from: w.me, folder: "Sent", to: ["gus.spam@kept.invalid"], at: day(11, 4) });

        const first = await knownSenderBackfill(db, { accountId: w.accountId, now: TODAY });
        expect(first.done).toBe(true);
        expect([...(await known(w)).keys()].sort()).toEqual([
          "ada.keller@written.invalid",
          "bo.ruf@written.invalid",
          "cleo.wirth@kept.invalid",
          "dana.frey@thread.invalid",
          "kim.boss@kept.invalid",
        ]);
        expect([...(await known(w)).values()].every((s) => s === "person")).toBe(true);
        // A screened-out sender keeps their rule as it was.
        const [spam] = await db
          .select()
          .from(rules)
          .where(and(eq(rules.accountId, w.accountId), eq(rules.match, "gus.spam@kept.invalid")));
        expect(spam!.destination).toBe("ohmail/Quarantine");
      });

      it("a page that fails is passed: the next run goes on after it", async () => {
        const w = await newWorld({ connected: CONNECTED, consented: true });
        const people = [
          "pa.a@written.invalid",
          "pa.b@written.invalid",
          "pa.c@written.invalid",
          "pa.d@written.invalid",
        ];
        for (const p of people)
          await insertLetter(w, { from: w.me, folder: "Sent", to: [p], at: day(11, 6) });
        await expect(
          knownSenderBackfill(db, {
            accountId: w.accountId,
            now: TODAY,
            page: 2,
            pages: 1,
            learn: async () => {
              throw new Error("statement timeout");
            },
          }),
        ).rejects.toThrow("statement timeout");
        const next = await knownSenderBackfill(db, { accountId: w.accountId, now: TODAY, page: 2, pages: 4 });
        expect(next.done).toBe(true);
        // The failed page's two people wait for the next walk; the rest were read now.
        expect([...(await known(w)).keys()].sort()).toEqual(people.slice(2));
      });

      it("never teaches a list's address from older mail, and reads an erased conversation's reply by its record", async () => {
        const w = await newWorld({ connected: CONNECTED, consented: true });
        await makeDrizzleRepo(db as never).recordListAddresses(w.accountId, ["club@lists.invalid"]);
        await insertLetter(w, {
          from: w.me,
          folder: "Sent",
          to: ["club@lists.invalid", "ria.lang@written.invalid"],
          at: day(8, 2),
        });
        // Replies whose cited letter is no longer held (its mailbox erased): the one an admission record
        // says was let in for itself alone stays out; the other was the person's own placement.
        const alone = await insertLetter(w, {
          from: "sam.alias@kept.invalid",
          folder: "INBOX",
          auth: "pass",
          decided: true,
          at: day(11, 2),
          headers: { "in-reply-to": ["<gone-1@erased.invalid>"] },
        });
        await db.insert(auditLog).values({
          accountId: w.accountId,
          action: auditAction("screener.correspondent_admitted"),
          payload: { messageId: alone, via: "replied", named: false },
        });
        await insertLetter(w, {
          from: "tea.moved@kept.invalid",
          folder: "INBOX",
          auth: "pass",
          decided: true,
          at: day(11, 2),
          headers: { "in-reply-to": ["<gone-2@erased.invalid>"] },
        });
        await knownSenderBackfill(db, { accountId: w.accountId, now: TODAY });
        expect([...(await known(w)).keys()].sort()).toEqual([
          "ria.lang@written.invalid",
          "tea.moved@kept.invalid",
        ]);
      });

      it("keeps the Sent review's answer: older recipients it could have shown are not learned silently", async () => {
        const w = await newWorld({ connected: CONNECTED, answered: ANSWERED });
        await insertLetter(w, {
          from: w.me,
          folder: "Sent",
          to: ["ivo.reviewed@written.invalid"],
          at: day(9, 20),
        });
        await knownSenderBackfill(db, { accountId: w.accountId, now: TODAY });
        expect((await known(w)).has("ivo.reviewed@written.invalid")).toBe(false);
      });

      it("pages, resumes where it stopped, rests once done, and teaches nothing twice", async () => {
        const w = await newWorld({ connected: CONNECTED, consented: true });
        const people = [
          "jo.a@written.invalid",
          "jo.b@written.invalid",
          "jo.c@written.invalid",
          "jo.d@written.invalid",
          "jo.e@written.invalid",
          "jo.f@written.invalid",
          "jo.g@written.invalid",
        ];
        // One Sent folder, its letters across two UID epochs: the cursor stands deep inside the range.
        for (const [n, p] of people.entries()) {
          await insertLetter(w, {
            from: w.me,
            folder: "Sent",
            to: [p],
            at: day(11, 5),
            uidvalidity: n < 4 ? 7n : 8n,
          });
        }
        const runs: number[] = [];
        for (let n = 0; n < 10; n++) {
          const r = await knownSenderBackfill(db, { accountId: w.accountId, now: TODAY, page: 2, pages: 1 });
          runs.push(r.learned);
          if (r.done) break;
        }
        expect(runs.reduce((a, b) => a + b, 0)).toBe(people.length);
        expect(runs.length, "several runs, each a page").toBeGreaterThan(2);
        expect([...(await known(w)).keys()].sort()).toEqual(people);
        const marks = await readPassProgress(db, accountPass("known_sender_backfill", w.accountId));
        expect(marks.doneAt).not.toBeNull();
        expect(await knownSenderBackfill(db, { accountId: w.accountId, now: TODAY }), "resting").toEqual({
          learned: 0,
          read: 0,
          done: true,
        });
        const again = await knownSenderBackfill(db, {
          accountId: w.accountId,
          now: new Date(TODAY.getTime() + KNOWN_SENDER_REWALK_MS + 1),
        });
        expect(again.done).toBe(true);
        expect(again.learned, "idempotent").toBe(0);
        expect(again.read).toBeGreaterThan(0);
      });
    });
  });
}

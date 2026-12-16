import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { randomUUID } from "node:crypto";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import { and, eq } from "drizzle-orm";
import { brandDialect } from "@trafficflow/db/dialect";
import { runMigrations } from "@trafficflow/db/admin";
import { PG_TEST_URL, realPgAvailable } from "@trafficflow/db/testing";
import {
  accountSettings, accounts, changeLog, folderState, mailboxes, messageInstances, messages, routingDecisions, rules,
  SCREENER_SUGGESTION_PROVENANCE, SCREENER_SUGGESTION_STATUS, type Tx,
} from "@trafficflow/db";
import { schema } from "@trafficflow/db/cloud";
import {
  ScreenerService, autoFiledSummary, SyncService, setAutoAct, setAutoSuggest, type ServiceContext,
} from "@trafficflow/services";
import {
  screenerActConsentFrom, screenerAutoActPass, type ScreenerActConsent,
} from "@ohmail/organizer/screener-auto-act";
import { repoWithFailingMethod } from "../../../packages/organizer/test/_fault.js";

/**
 * ═══ THE ACT FILES A SENDER AS THE PRESS FILES THEM, BUT FOR TWO NAMED DIVERGENCES, AND ONLY ON ITS
 *     OWN CONSENT ════════════════════════════════════════════════════════════════════════════════
 *
 * The act is the account's own Apply, taken for them. The control is `ScreenerService`'s `decide` —
 * the function behind the button — on a twin account seeded identically, rows compared. The two
 * divergences, each asserted where it shows: the act stamps no screening baseline; and a deny bought
 * on a letter its provider did not confirm files that letter alone, with no rule and listed under
 * Filed automatically to put back, where the press, a person deciding about the address, files every
 * held letter under their rule. The seeded letters carry the provider's `pass`, as a Gmail-held
 * mailbox's would. The last
 * two arms hold the consent: bought suggestions arm nothing without it, driven on the lane's real
 * Postgres as the worker's cycle tail drives the act. Advice to let a sender in files
 * nothing on this store either: only a person's press admits.
 *
 * MUTATIONS WATCHED (each restored, `cmp`-proven): `stampBaseline: false` → `true` ⇒ the divergence
 * arm; the consent re-ask + `return null` deleted ⇒ the revoke arm; the consent probe deleted ⇒
 * the no-consent arm. The last cases drive the consent the cycle tail hands the pass
 * and the refusal the act records on the suggestion row.
 */

const AVAILABLE = await realPgAvailable();
const SCREENER = "ohmail/Screener";
const SPAM = "ohmail/Quarantine";
const NOW = new Date("2026-09-22T10:00:00.000Z");
/** A consent that is always given — the pass's own mechanics, apart from the column. */
const GIVEN: ScreenerActConsent = { stillGiven: async () => true };
/**
 * WHAT THE CYCLE TAIL HANDS THE PASS — `apps/worker/src/index.ts`'s call, pinned by the callers
 * census. At the base every caller handed `null`.
 */
const cycleTailConsent = (accountId: string): ScreenerActConsent | null => screenerActConsentFrom(accountId);

describe.skipIf(!AVAILABLE)("screener auto-act — the act and the press write one thing", () => {
  let db: ReturnType<typeof drizzle<typeof schema>>;
  let sql: ReturnType<typeof postgres>;

  beforeAll(async () => {
    await runMigrations(PG_TEST_URL);
    sql = postgres(PG_TEST_URL, { max: 4, onnotice: () => {} });
    db = brandDialect(drizzle(sql, { schema }), "pg");
  }, 60_000);

  afterAll(async () => {
    await sql?.end({ timeout: 5 });
  });

  /** The letter's copy in the Screener, as the ingest records one: what the act reads as held. */
  async function copyOnRecord(w: { accountId: string; mailboxId: string }, messageId: string, uid: number): Promise<void> {
    await db.insert(messageInstances).values({
      accountId: w.accountId, mailboxId: w.mailboxId, messageId, folder: SCREENER, uidvalidity: 1n, uid, isPrimary: true,
    });
  }

  /** One account, one mailbox, `n` held senders each with a confident Spam verdict. */
  async function seed(n: number, opts: { suggest?: boolean } = {}): Promise<{
    accountId: string; mailboxId: string; ids: string[]; senders: string[];
  }> {
    const accountId = randomUUID();
    const tag = accountId.slice(0, 8);
    await db.insert(accounts).values({ id: accountId, name: `act-${tag}` });
    const [mb] = await db.insert(mailboxes).values({
      accountId, provider: "imap", address: `act-${tag}@example.test`, status: "connected",
    }).returning();
    await db.insert(accountSettings).values({ accountId, screeningScope: "all_time" }).onConflictDoUpdate({
      target: accountSettings.accountId,
      set: { screeningScope: "all_time" },
    });
    const ids: string[] = [];
    const senders: string[] = [];
    for (let i = 0; i < n; i++) {
      const from = `held${i}-${tag}@spam.test`;
      const [m] = await db.insert(messages).values({
        accountId, mailboxId: mb!.id, bodyHash: `act-h-${tag}-${i}`, dedupKey: `act:${tag}:${i}`,
        subject: `offer ${i}`, fromAddress: from, authVerdict: "pass",
        nativeLocator: { folder: SCREENER, ref: `1:${200 + i}` },
      }).returning();
      await db.insert(folderState).values({
        messageId: m!.id, accountId: m!.accountId, desiredFolder: SCREENER, observedFolder: SCREENER,
        lastSetBy: "us", reconcileStatus: "reconciled", conflict: false,
      });
      await copyOnRecord({ accountId, mailboxId: mb!.id }, m!.id, 200 + i);
      if (opts.suggest !== false) {
        await db.insert(routingDecisions).values({
          accountId, messageId: m!.id, inputProvenance: SCREENER_SUGGESTION_PROVENANCE,
          destination: SPAM, confidence: 0.95, rationale: "", spam: true,
          status: SCREENER_SUGGESTION_STATUS, senderReason: "none",
        });
      }
      ids.push(m!.id);
      senders.push(from);
    }
    return { accountId, mailboxId: mb!.id, ids, senders };
  }

  /** The folder intent a decision leaves, with the row's own identity stripped. */
  const intentOf = async (id: string) => {
    const [r] = await db.select().from(folderState).where(eq(folderState.messageId, id)).limit(1);
    return {
      desired: r!.desiredFolder, observed: r!.observedFolder,
      lastSetBy: r!.lastSetBy, status: r!.reconcileStatus, conflict: r!.conflict,
    };
  };
  /** The promoted rule a decision leaves, likewise. */
  const ruleOf = async (accountId: string, match: string) => {
    const [r] = await db.select().from(rules)
      .where(and(eq(rules.accountId, accountId), eq(rules.match, match))).limit(1);
    return r === undefined ? null : {
      kind: r.kind, destination: r.destination, provenance: r.provenance, enabled: r.enabled,
      retroRequested: r.retroRequestedAt !== null,
    };
  };
  const baselineOf = async (accountId: string) => {
    const [r] = await db.select({ at: accountSettings.screeningBaselineAt })
      .from(accountSettings).where(eq(accountSettings.accountId, accountId)).limit(1);
    return r!.at;
  };

  it("files the sender the press would file, into the same folder state and the same promoted rule", async () => {
    const acted = await seed(1);
    const pressed = await seed(1);

    const r = await screenerAutoActPass(db as unknown as Tx, { accountId: acted.accountId, consent: GIVEN }, NOW);
    expect(r, "the act filed nothing — every comparison below would be vacuous").toMatchObject({
      ran: true, filed: 1, failed: 0,
    });

    // THE CONTROL: the door behind the button, with the arguments its own validate step derives
    // from a `dest` — `decision: "no"` is what `effectForDestination('ohmail/Quarantine')` forces,
    // and the service refuses the pair if they disagree.
    // No classifier and no credits: `decide` is the read-path service's own method and buys
    // nothing — the deps a suggest would need are absent on purpose.
    const press = new ScreenerService({});
    const ctx: ServiceContext = {
      db: db as unknown as ServiceContext["db"], accountId: pressed.accountId, userId: null,
      now: () => NOW, requestId: randomUUID(),
    };
    await press.decide(ctx, pressed.ids[0]!, { decision: "no", dest: SPAM });

    expect(await intentOf(acted.ids[0]!)).toEqual(await intentOf(pressed.ids[0]!));
    expect(await intentOf(acted.ids[0]!)).toMatchObject({ desired: SPAM, lastSetBy: "us", status: "pending" });

    const actedRule = await ruleOf(acted.accountId, acted.senders[0]!);
    expect(actedRule).toEqual(await ruleOf(pressed.accountId, pressed.senders[0]!));
    expect(actedRule).toMatchObject({ kind: "sender", destination: SPAM, provenance: "promoted", enabled: true });

    // THE ONE DIVERGENCE HERE, NAMED: the press is a person answering, so it stamps the screening
    // baseline the window is measured back from; the act is not a press and must not move an
    // account-wide cutoff nobody asked about. The drain reads `stampBaseline` the same way.
    expect(await baselineOf(pressed.accountId), "the press stopped stamping the baseline").toEqual(NOW);
    expect(await baselineOf(acted.accountId), "the act moved an account-wide cutoff").toBeNull();
  }, 60_000);

  it("stops at the sender the withdrawal reached, and reports the revoke rather than a drained queue", async () => {
    const { accountId, ids } = await seed(8);

    // The consent is asked once before any read, then once per sender inside that sender's
    // transaction under the account's row lock; it answers yes for the probe and the first sender
    // and is then withdrawn, so the walk must stop at the second.
    let asked = 0;
    const withdrawnAfterOne: ScreenerActConsent = { stillGiven: async () => ++asked <= 2 };

    const res = await screenerAutoActPass(db as unknown as Tx, { accountId, consent: withdrawnAfterOne }, NOW);

    expect(res.ran, "the consent was not live — this proves nothing about a WALK").toBe(true);
    expect(res.filed).toBe(1);
    expect(res.revoked, "a withdrawn consent must stop the walk").toBe(true);
    expect(asked, "the consent was not asked again per sender").toBe(3);

    // Every sender it did not reach is still held, still carrying its own suggestion.
    const desired = await Promise.all(ids.map(async (id) => (await intentOf(id)).desired));
    expect(desired.filter((d) => d === SCREENER).length).toBe(ids.length - res.filed);
  }, 60_000);

  it("a sender with no stored advice is left alone, however long the setting has been on", async () => {
    const { accountId, ids } = await seed(2, { suggest: false });
    const r = await screenerAutoActPass(db as unknown as Tx, { accountId, consent: GIVEN }, NOW);
    expect(r).toMatchObject({ ran: true, filed: 0, kept: 2 });
    for (const id of ids) expect((await intentOf(id)).desired).toBe(SCREENER);
  }, 60_000);

  /* BOUGHT SUGGESTIONS ARE NO CONSENT TO ACT. Driven as the worker's cycle tail drives the act,
     with the consent every production caller passes (pinned by the callers census). Red at an
     earlier base, where the act took another switch as its opt-in and filed the stranger into Spam. */
  it("with suggestions bought and no consent to act, the act files nothing", async () => {
    const w = await seed(1);
    // Buying suggestions is not consent to act on them either.
    await db.update(accountSettings).set({ autoSuggestAt: NOW })
      .where(eq(accountSettings.accountId, w.accountId));
    const acted = await screenerAutoActPass(
      db as unknown as Tx, { accountId: w.accountId, consent: cycleTailConsent(w.accountId) }, NOW,
    );
    expect(acted, "the act ran without its consent").toMatchObject({ ran: false, filed: 0 });
    expect((await intentOf(w.ids[0]!)).desired, "a suggestion was acted on").toBe(SCREENER);
    expect(await ruleOf(w.accountId, w.senders[0]!), "the act promoted a rule").toBeNull();
  }, 60_000);

  /* CONTROL: the act's own consent, given, still files: nothing but that consent is in play. */
  it("the act's own consent, given, files the confident sender", async () => {
    const w = await seed(1);
    const r = await screenerAutoActPass(db as unknown as Tx, { accountId: w.accountId, consent: GIVEN }, NOW);
    expect(r).toMatchObject({ ran: true, filed: 1, failed: 0 });
    expect((await intentOf(w.ids[0]!)).desired).toBe(SPAM);
  }, 60_000);

  /** The person's own writers, as `PATCH /consent/settings` runs them. */
  const ctxOf = (accountId: string): ServiceContext => ({
    db: db as unknown as ServiceContext["db"], accountId, userId: null, now: () => NOW, requestId: randomUUID(),
  });
  const actColumn = async (accountId: string) => {
    const [r] = await db.select({ at: accountSettings.screenerAutoActAt })
      .from(accountSettings).where(eq(accountSettings.accountId, accountId)).limit(1);
    return r?.at ?? null;
  };
  const personDecidedOf = async (accountId: string, match: string) => {
    const [r] = await db.select({ at: rules.personDecidedAt }).from(rules)
      .where(and(eq(rules.accountId, accountId), eq(rules.match, match))).limit(1);
    return r === undefined ? "no rule" : r.at;
  };

  /* ROW 1 — THE ACT HAS ITS OWN CONSENT. Turned on through the person's writers, the consent the
     cycle tail hands the pass files the confident sender and writes the rule as ohmail's. Red at
     the base, where the cycle tail handed `null` and nothing could turn it on. */
  it("with the act turned on, the cycle tail's consent files the confident sender as ohmail's rule", async () => {
    const w = await seed(1);
    await setAutoSuggest(ctxOf(w.accountId), true);
    await setAutoAct(ctxOf(w.accountId), true);
    expect(await actColumn(w.accountId), "the writer stored nothing").toEqual(NOW);

    const r = await screenerAutoActPass(
      db as unknown as Tx, { accountId: w.accountId, consent: cycleTailConsent(w.accountId) }, NOW,
    );
    expect(r, "the act's own consent did not arm it").toMatchObject({ ran: true, filed: 1, failed: 0 });
    expect((await intentOf(w.ids[0]!)).desired).toBe(SPAM);
    expect(await ruleOf(w.accountId, w.senders[0]!)).toMatchObject({ provenance: "promoted", destination: SPAM });
    expect(await personDecidedOf(w.accountId, w.senders[0]!), "the rule reads as the person's").toBeNull();
  }, 60_000);

  it("the account's AI switch off outranks the act's consent: nothing is read or filed", async () => {
    const w = await seed(1);
    await setAutoSuggest(ctxOf(w.accountId), true);
    await setAutoAct(ctxOf(w.accountId), true);
    await db.update(accounts).set({ aiEnabled: false }).where(eq(accounts.id, w.accountId));
    const r = await screenerAutoActPass(
      db as unknown as Tx, { accountId: w.accountId, consent: cycleTailConsent(w.accountId) }, NOW,
    );
    expect(r).toMatchObject({ ran: false, filed: 0 });
    expect((await intentOf(w.ids[0]!)).desired).toBe(SCREENER);
    expect(await ruleOf(w.accountId, w.senders[0]!)).toBeNull();
  }, 60_000);

  it("turning automatic suggestions off withdraws the act; the act alone is refused", async () => {
    const w = await seed(1);
    await expect(setAutoAct(ctxOf(w.accountId), true), "the act turned on without suggestions")
      .rejects.toMatchObject({ code: "auto_suggest_required", httpStatus: 400 });
    expect(await actColumn(w.accountId)).toBeNull();

    await setAutoSuggest(ctxOf(w.accountId), true);
    await setAutoAct(ctxOf(w.accountId), true);
    expect(await setAutoSuggest(ctxOf(w.accountId), false)).toEqual({ autoSuggestAt: null, autoActAt: null });
    expect(await actColumn(w.accountId), "suggestions off left the act on").toBeNull();
    const r = await screenerAutoActPass(
      db as unknown as Tx, { accountId: w.accountId, consent: cycleTailConsent(w.accountId) }, NOW,
    );
    expect(r).toMatchObject({ ran: false, filed: 0 });
  }, 60_000);

  /* ROW 2 — A REFUSED ACT IS TOLD. The apply fails once INSIDE the act's transaction (the rule
     insert, through the handle `transaction` hands its callback); the suggestion row records
     `store_fault`, rides the delta, and the next act that files clears it. */
  it("a refused act records its refusal on the suggestion row and the mirror entity carries it", async () => {
    const w = await seed(1);
    const [sug] = await db.select({ id: routingDecisions.id }).from(routingDecisions)
      .where(eq(routingDecisions.messageId, w.ids[0]!)).limit(1);
    let faults = 0;
    const faulty = repoWithFailingMethod(db, "insert", () => {
      faults++;
      throw new Error("injected store fault");
    }, { times: 1, sync: true });

    const r = await screenerAutoActPass(faulty as unknown as Tx, { accountId: w.accountId, consent: GIVEN }, NOW);
    expect(faults, "the fault never fired inside the act").toBe(1);
    expect(r).toMatchObject({ ran: true, filed: 0, failed: 1 });
    expect((await intentOf(w.ids[0]!)).desired, "a failed act moved mail").toBe(SCREENER);
    expect(await ruleOf(w.accountId, w.senders[0]!), "a failed act left a rule").toBeNull();

    const [row] = await db.select({ at: routingDecisions.actRefusedAt, why: routingDecisions.actRefusal })
      .from(routingDecisions).where(eq(routingDecisions.id, sug!.id));
    expect(row).toEqual({ at: NOW, why: "store_fault" });
    const sync = new SyncService();
    const ctx = ctxOf(w.accountId);
    const refused = await sync.getChanges(ctx, { types: ["screener_suggestion"] });
    const entity = refused.changes.updates.find((change) => change.id === sug!.id)?.entity;
    expect(entity).toMatchObject({ actRefusal: "store_fault", actRefusedAt: NOW.toISOString() });
    const changes = await db.select({ op: changeLog.op }).from(changeLog).where(and(
      eq(changeLog.accountId, w.accountId), eq(changeLog.entityType, "screener_suggestion"),
      eq(changeLog.entityId, sug!.id),
    ));
    expect(changes.map((c) => c.op), "the refusal did not ride the delta").toContain("update");

    // The next act that files clears it.
    const again = await screenerAutoActPass(db as unknown as Tx, { accountId: w.accountId, consent: GIVEN }, NOW);
    expect(again).toMatchObject({ filed: 1, failed: 0 });
    const [cleared] = await db.select({ at: routingDecisions.actRefusedAt, why: routingDecisions.actRefusal })
      .from(routingDecisions).where(eq(routingDecisions.id, sug!.id));
    expect(cleared).toEqual({ at: null, why: null });
    const filed = await sync.getChanges(ctx, { since: refused.cursor, types: ["screener_suggestion"] });
    expect(filed.changes.deletes).toContainEqual(expect.objectContaining({ id: sug!.id, type: "screener_suggestion" }));
    expect([...filed.changes.updates, ...filed.changes.creates].some((change) => change.id === sug!.id)).toBe(false);
  }, 60_000);

  /** One waiting sender at a brand's own domain, its provider's verdict `verdict`, advised to the Ohbox. */
  async function brandHeld(verdict: string | null): Promise<{ accountId: string; mailboxId: string; id: string; sender: string }> {
    const w = await seed(0);
    const sender = "service@paypal.com";
    const [m] = await db.insert(messages).values({
      accountId: w.accountId, mailboxId: w.mailboxId, bodyHash: `brand-${w.accountId}`, dedupKey: `brand:${w.accountId}`,
      subject: "Your receipt", fromAddress: sender, authVerdict: verdict,
      nativeLocator: { folder: SCREENER, ref: "1:900" },
    }).returning();
    await db.insert(folderState).values({
      messageId: m!.id, accountId: m!.accountId, desiredFolder: SCREENER, observedFolder: SCREENER,
      lastSetBy: "us", reconcileStatus: "reconciled", conflict: false,
    });
    await copyOnRecord(w, m!.id, 900);
    await db.insert(routingDecisions).values({
      accountId: w.accountId, messageId: m!.id, inputProvenance: SCREENER_SUGGESTION_PROVENANCE,
      destination: "INBOX", confidence: 0.95, rationale: "", spam: false, status: SCREENER_SUGGESTION_STATUS,
    });
    return { accountId: w.accountId, mailboxId: w.mailboxId, id: m!.id, sender };
  }

  it("advice to let a sender in files nothing and writes nothing, confirmed by its provider or not", async () => {
    for (const verdict of ["unavailable", "pass"]) {
      const w = await brandHeld(verdict);
      const r = await screenerAutoActPass(db as unknown as Tx, { accountId: w.accountId, consent: GIVEN }, NOW);
      expect(r, verdict).toMatchObject({ ran: true, filed: 0, kept: 1 });
      expect((await intentOf(w.id)).desired, verdict).toBe(SCREENER);
      expect(await ruleOf(w.accountId, w.sender), verdict).toBeNull();
    }
  }, 60_000);

  /** Another sender's held letter in the same account, with no advice of its own. */
  async function heldBeside(
    w: { accountId: string; mailboxId: string }, from: string, ref: number,
    facts: { authVerdict: string | null; senderCheck?: "impersonation"; senderCheckBrand?: string },
  ): Promise<string> {
    const [m] = await db.insert(messages).values({
      accountId: w.accountId, mailboxId: w.mailboxId, bodyHash: `beside-${ref}-${w.accountId}`,
      dedupKey: `beside:${ref}:${w.accountId}`, subject: "hello there", fromAddress: from,
      nativeLocator: { folder: SCREENER, ref: `1:${ref}` }, ...facts,
    }).returning();
    await db.insert(folderState).values({
      messageId: m!.id, accountId: m!.accountId, desiredFolder: SCREENER, observedFolder: SCREENER,
      lastSetBy: "us", reconcileStatus: "reconciled", conflict: false,
    });
    await copyOnRecord(w, m!.id, ref);
    return m!.id;
  }

  it("rechecks a planned Spam promotion after a neighbour arrives without evidence", async () => {
    const w = await seed(1);
    const sender = w.senders[0]!;
    const neighbour = await heldBeside(w, sender, 905, { authVerdict: null });
    await db.update(folderState).set({ desiredFolder: "INBOX" }).where(eq(folderState.messageId, neighbour));
    const consent: ScreenerActConsent = {
      stillGiven: async (tx) => {
        // Enter the held bag after planning, at the transaction's second consent read.
        if (tx !== db) await tx.update(folderState).set({ desiredFolder: SCREENER })
          .where(eq(folderState.messageId, neighbour));
        return true;
      },
    };
    const result = await screenerAutoActPass(db as unknown as Tx, { accountId: w.accountId, consent }, NOW);
    expect(result).toMatchObject({ filed: 0, kept: 1, failed: 0 });
    for (const id of [neighbour, w.ids[0]!]) expect((await intentOf(id)).desired).toBe(SCREENER);
    expect(await ruleOf(w.accountId, sender)).toBeNull();
  });

  /** A genuine letter (`pass`, backdated by its Date) and a newer one its provider did not confirm, advised to Spam. */
  it.each([true, false])("keeps a confirmed advisory invoice that enters the held bag after planning (legacy advice: %s)", async (legacy) => {
    const w = await seed(1);
    const sender = w.senders[0]!;
    const advisory = await heldBeside(w, sender, 906, { authVerdict: "pass" });
    await db.update(messages).set({
      fromName: "Velunora Billing", subject: "Final reminder: Your invoice is overdue",
    }).where(eq(messages.id, advisory));
    if (legacy) {
      await db.insert(routingDecisions).values({
        accountId: w.accountId, messageId: advisory, inputProvenance: SCREENER_SUGGESTION_PROVENANCE,
        destination: SPAM, confidence: 0.95, rationale: "", spam: true, status: SCREENER_SUGGESTION_STATUS,
        senderReason: "impersonation", createdAt: new Date(NOW.getTime() - 60_000),
      });
    }
    await db.update(folderState).set({ desiredFolder: "INBOX" }).where(eq(folderState.messageId, advisory));
    const consent: ScreenerActConsent = {
      stillGiven: async (tx) => {
        if (tx !== db) await tx.update(folderState).set({ desiredFolder: SCREENER })
          .where(eq(folderState.messageId, advisory));
        return true;
      },
    };
    const result = await screenerAutoActPass(db as unknown as Tx, { accountId: w.accountId, consent }, NOW);
    expect(result).toMatchObject({ filed: 0, kept: 1, failed: 0, crowdDenies: 1 });
    expect((await intentOf(advisory)).desired).toBe(SCREENER);
    expect((await intentOf(w.ids[0]!)).desired).toBe(SPAM);
    expect(await ruleOf(w.accountId, sender)).toBeNull();
  });

  async function genuineAndForged(): Promise<{
    accountId: string; mailboxId: string; genuine: string; forged: string; sender: string;
  }> {
    const w = await seed(0);
    const sender = "service@paypal.com";
    const letter = async (ref: number, authVerdict: string, date: Date): Promise<string> => {
      const [m] = await db.insert(messages).values({
        accountId: w.accountId, mailboxId: w.mailboxId, bodyHash: `mixed-${ref}-${w.accountId}`,
        dedupKey: `mixed:${ref}:${w.accountId}`, subject: "Your receipt", fromAddress: sender, authVerdict, date,
        nativeLocator: { folder: SCREENER, ref: `1:${ref}` },
      }).returning();
      await db.insert(folderState).values({
        messageId: m!.id, accountId: m!.accountId, desiredFolder: SCREENER, observedFolder: SCREENER,
        lastSetBy: "us", reconcileStatus: "reconciled", conflict: false,
      });
      await copyOnRecord(w, m!.id, ref);
      return m!.id;
    };
    const genuine = await letter(910, "pass", new Date(Date.UTC(2020, 0, 1)));
    const forged = await letter(911, "unavailable", NOW);
    await db.update(messages).set({
      fromName: "PostFinance Billing", subject: "Final reminder: Your payment method expired",
    }).where(eq(messages.id, forged));
    await db.insert(routingDecisions).values({
      accountId: w.accountId, messageId: forged, inputProvenance: SCREENER_SUGGESTION_PROVENANCE,
      destination: SPAM, confidence: 0.95, rationale: "", spam: true, status: SCREENER_SUGGESTION_STATUS, senderReason: "impersonation",
    });
    return { accountId: w.accountId, mailboxId: w.mailboxId, genuine, forged, sender };
  }

  it("a deny on a forged letter: the act files that letter as the press does, and diverges on the rest", async () => {
    const acted = await genuineAndForged();
    const pressed = await genuineAndForged();
    const r = await screenerAutoActPass(db as unknown as Tx, { accountId: acted.accountId, consent: GIVEN }, NOW);
    expect(r).toMatchObject({ ran: true, filed: 0, kept: 1, failed: 0, unconfirmedDenies: 1 });
    await new ScreenerService({}).decide(ctxOf(pressed.accountId), pressed.forged, { decision: "no", dest: SPAM });

    expect(await intentOf(acted.forged)).toEqual(await intentOf(pressed.forged));
    expect(await intentOf(acted.forged)).toMatchObject({ desired: SPAM, lastSetBy: "us", status: "pending" });
    // THE DIVERGENCE, NAMED: the press is a person deciding about the address, so every held letter
    // moves under their rule; the act's advice may be about a forgery of it, so the genuine letter
    // waits for a person and no rule is written.
    expect((await intentOf(pressed.genuine)).desired).toBe(SPAM);
    expect(await personDecidedOf(pressed.accountId, pressed.sender)).toEqual(NOW);
    expect((await intentOf(acted.genuine)).desired, "the act filed the genuine letter on a forgery's advice").toBe(SCREENER);
    expect(await ruleOf(acted.accountId, acted.sender), "the act wrote a rule on a forgery's advice").toBeNull();
    // With no rule to undo, the act's filing is listed to put back; the press's undo is its rule.
    expect((await autoFiledSummary(db as unknown as Tx, acted.accountId)).items.map((i) => [i.messageId, i.to]))
      .toEqual([[acted.forged, SPAM]]);
    expect((await autoFiledSummary(db as unknown as Tx, pressed.accountId)).items).toEqual([]);
  }, 60_000);

  it("each sender's own letters: another sender's unconfirmed letter leaves a confirmed sender's deny whole", async () => {
    const w = await seed(1);
    const stranger = await heldBeside(w, "anna@studio-nord.example", 904, { authVerdict: "unavailable" });
    const r = await screenerAutoActPass(db as unknown as Tx, { accountId: w.accountId, consent: GIVEN }, NOW);
    expect(await ruleOf(w.accountId, w.senders[0]!), "a confirmed sender's deny was cut for another sender's letter")
      .toMatchObject({ destination: SPAM, provenance: "promoted" });
    expect((await intentOf(w.ids[0]!)).desired).toBe(SPAM);
    expect((await intentOf(stranger)).desired).toBe(SCREENER);
    expect(r).toMatchObject({ filed: 1, unconfirmedDenies: 0 });
  }, 60_000);
});

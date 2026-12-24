/**
 * THE SENT-MAIL REVIEW COMES BACK ON THE PHONE FOR A MAILBOX CONNECTED LATER. The review is answered once, and a
 * mailbox whose first import finishes after the answer brings sent mail the answer never saw. The phone then asks
 * again, about the people that mail revealed and nobody else; "Not now", and a second review with nobody new, are
 * kept for that import, so a later mailbox asks again and a new launch does not read the sent mail again.
 */
import { afterEach, describe, expect, it } from "vitest";
import { Copy } from "../src/copy";
import { resetLocaleRegisterForTests, setActiveLocale } from "../src/i18n/locale";
import {
  advanceSeedOffer, bindSeedOfferKV, relaunchSeedOfferForTests, seedLater, seedNotNowKey, seedOfferOf, seedReviewHeld,
  seedStage, type SeedFacts, type SeedMailbox, type SeedReview,
} from "../src/state/seed-offer";
import type { SecureKV } from "../src/state/servers";
import { seedReviewOf } from "./helpers/old-phone-requests";

const ANSWERED = "2026-08-19T09:00:00Z";
const FIRST: SeedMailbox = { status: "active", organizerRole: "organizer", initialImportCompletedAt: "2026-08-19T06:00:00Z" };
const LATER: SeedMailbox = { status: "active", organizerRole: "organizer", initialImportCompletedAt: "2026-08-21T06:00:00Z" };
const LATER_STILL: SeedMailbox = { status: "active", organizerRole: "organizer", initialImportCompletedAt: "2026-08-23T06:00:00Z" };

const facts = (rows: SeedMailbox[], confirmedAt: string | null = ANSWERED): SeedFacts => ({
  seed: { known: true, carried: true, confirmedAt }, mailboxes: { known: true, rows }, profileQuestionOpen: false,
});

const person = (address: string, over: Record<string, unknown> = {}): Record<string, unknown> =>
  ({ address, name: null, messages: 1, lastWrittenAt: null, alreadyDecided: false, ...over });
/* What the door answers: two people the first review showed, one a rule stands for, one only the later mailbox names. */
const WIRE = {
  candidates: [
    person("ada@first.example", { fresh: false }),
    person("bo@first.example", { fresh: false }),
    person("old@second.example", { fresh: true, alreadyDecided: true }),
    person("dee@second.example", { fresh: true }),
  ],
  excluded: [{ address: "no-reply@bank.example", reason: "robot-recipient" }],
  scannedMessages: 40,
  truncated: false,
};

function memoryKV(): SecureKV & { map: Map<string, string> } {
  const map = new Map<string, string>();
  return { map, get: async (k) => map.get(k) ?? null, set: async (k, v) => void map.set(k, v), remove: async (k) => void map.delete(k) };
}
function reader(wire: unknown = WIRE) {
  let reads = 0;
  return { reads: () => reads, read: async (): Promise<SeedReview | null> => { reads += 1; return seedReviewOf(wire); } };
}

afterEach(() => { relaunchSeedOfferForTests(); resetLocaleRegisterForTests(); });

describe("the sent-mail seed on the phone, after a mailbox connected later", () => {
  it("is owed again once that mailbox's first import finished after the answer, and not before", () => {
    expect(seedStage(facts([FIRST]))).toBe("none");
    expect(seedStage(facts([FIRST, { ...LATER, initialImportCompletedAt: null }]))).toBe("none");
    expect(seedStage(facts([FIRST, LATER]))).toBe("owed");
    expect(seedStage(facts([FIRST, { ...LATER, organizerRole: "reader" }])), "a mailbox only read here").toBe("none");
  });

  it("asks only about the people the later mailbox revealed, and says so", async () => {
    bindSeedOfferKV(memoryKV());
    const r = reader();
    const f = facts([FIRST, LATER]);
    await advanceSeedOffer("owner-a", f, r.read);
    const offer = seedOfferOf("owner-a", f);
    expect(offer.kind).toBe("offer");
    if (offer.kind !== "offer") return;
    expect(offer.fresh).toBe(true);
    expect(offer.review.candidates.map((c) => c.address)).toEqual(["dee@second.example"]);
    expect(offer.review.excluded).toEqual([]);
    expect(seedReviewHeld("owner-a")?.candidates.map((c) => c.address)).toEqual(["dee@second.example"]);
    expect(Copy.seedTitleMore(1)).toBe("You've written to 1 more person.");
    expect(Copy.seedTitleMore(3)).toBe("You've written to 3 more people.");
    setActiveLocale("de");
    expect(Copy.seedTitleMore(1)).toBe("Du hast 1 weiteren Person geschrieben.");
    expect(Copy.seedTitleMore(3)).toBe("Du hast 3 weiteren Leuten geschrieben.");
  });

  it("the first review still asks about everybody", async () => {
    bindSeedOfferKV(memoryKV());
    const r = reader();
    const f = facts([FIRST, LATER], null);
    await advanceSeedOffer("owner-a", f, r.read);
    const offer = seedOfferOf("owner-a", f);
    expect(offer.kind === "offer" && offer.fresh).toBe(false);
    expect(offer.kind === "offer" && offer.review.candidates.length).toBe(4);
  });

  it("'Not now' is kept for that import: a new launch does not ask, a mailbox imported later does", async () => {
    const kv = memoryKV();
    bindSeedOfferKV(kv);
    const r = reader();
    const f = facts([FIRST, LATER]);
    await advanceSeedOffer("owner-a", f, r.read);
    await seedLater("owner-a");
    expect(seedOfferOf("owner-a", f).kind).toBe("settled");

    relaunchSeedOfferForTests();
    bindSeedOfferKV(kv);
    await advanceSeedOffer("owner-a", f, r.read);
    expect(seedOfferOf("owner-a", f).kind).toBe("settled");
    expect(r.reads(), "a kept 'Not now' still read the review").toBe(1);

    const more = facts([FIRST, LATER, LATER_STILL]);
    await advanceSeedOffer("owner-a", more, r.read);
    expect(seedOfferOf("owner-a", more).kind, "the mailbox imported later was not offered").toBe("offer");
  });

  it("nobody new is kept on the phone: the next launch does not read the sent mail again", async () => {
    const kv = memoryKV();
    bindSeedOfferKV(kv);
    const nobodyNew = { ...WIRE, candidates: WIRE.candidates.map((c) => ({ ...c, fresh: false })) };
    const r = reader(nobodyNew);
    const f = facts([FIRST, LATER]);
    await advanceSeedOffer("owner-a", f, r.read);
    expect(seedOfferOf("owner-a", f).kind).toBe("settled");
    relaunchSeedOfferForTests();
    bindSeedOfferKV(kv);
    await advanceSeedOffer("owner-a", f, r.read);
    expect(seedOfferOf("owner-a", f).kind).toBe("settled");
    expect(r.reads()).toBe(1);
  });

  it("a 'Not now' an earlier version kept still holds, and a mailbox imported later asks again", async () => {
    const kv = memoryKV();
    kv.map.set(seedNotNowKey("owner-a"), "1");
    bindSeedOfferKV(kv);
    const r = reader();
    const f = facts([FIRST], null);
    await advanceSeedOffer("owner-a", f, r.read);
    expect(seedOfferOf("owner-a", f).kind).toBe("settled");
    expect(r.reads()).toBe(0);

    relaunchSeedOfferForTests();
    bindSeedOfferKV(kv);
    const more = facts([FIRST, LATER], null);
    await advanceSeedOffer("owner-a", more, r.read);
    expect(seedOfferOf("owner-a", more).kind).toBe("offer");
  });

  it("a door that does not say who is new (an older server) shows nobody", async () => {
    bindSeedOfferKV(memoryKV());
    const r = reader({ ...WIRE, candidates: WIRE.candidates.map(({ fresh: _fresh, ...c }) => c) });
    const f = facts([FIRST, LATER]);
    await advanceSeedOffer("owner-a", f, r.read);
    expect(seedOfferOf("owner-a", f).kind).toBe("settled");
  });
});

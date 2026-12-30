import { describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import {
  awayResponders, mailboxes, mailboxProfileMirror, markRequestsApplied, markRequestsRefused, markRequestsSent, organizerRequests,
} from "@trafficflow/db";
import { AwayResponderService } from "../src/index.js";
import { statedAway } from "../src/away-standing.js";
import { readProfileChange } from "../src/profile-change.js";
import { makeCtx } from "./helpers.js";

/**
 * AN ACCOUNT ORGANIZED ELSEWHERE SHOWS THE RESPONDER IN FORCE THERE. A save on such an install travels and writes no
 * row here, so this install's own row says nothing about who gets a reply.
 */
const away = new AwayResponderService();
type World = Awaited<ReturnType<typeof makeCtx>>;
const HOUR = 3_600_000;

const PUBLISHED = {
  enabled: true, body: "Away until Friday.", startsAt: null, endsAt: null,
  audience: "everyone", throttle: "per_week", piles: ["INBOX", "ohmail/News"],
};
const EDIT = { enabled: true, body: "Back on Tuesday.", audience: "screened_in", throttle: "per_day", piles: ["INBOX"] } as const;
const OLD = { enabled: false, body: "old words", audience: "screened_in" } as const;

async function hold(w: World, mailboxId: string, name = "ohmail Cloud", since: Date | null = null, install: string | null = null): Promise<void> {
  await w.db.update(mailboxes).set({
    organizerRole: "reader", organizerState: "held", organizedByCapabilities: "requests,profile",
    organizedByKind: "local", organizedByName: name, organizedSince: since, organizedByInstallId: install,
  }).where(eq(mailboxes.id, mailboxId));
}

async function second(w: World, name: string): Promise<string> {
  const [mb] = await w.db.insert(mailboxes).values({
    accountId: w.accountId, provider: "imap", address: "second@lichtgrat.example",
  }).returning();
  await hold(w, mb!.id, name);
  return mb!.id;
}

async function publish(w: World, mailboxId: string, awayResponder: unknown, more: { applied?: string[]; at?: Date } = {}): Promise<void> {
  const doc = {
    awayResponder, updatedAt: (more.at ?? w.ctx.now()).toISOString(), ...(more.applied ? { applied: more.applied } : {}),
  };
  await w.db.insert(mailboxProfileMirror).values({
    mailboxId, accountId: w.accountId, uidvalidity: 7n, uid: 1, doc, readAt: w.ctx.now(),
  }).onConflictDoUpdate({ target: mailboxProfileMirror.mailboxId, set: { doc } });
}

async function newest(w: World, mailboxId = w.mailboxId): Promise<string> {
  const rows = await w.db.select().from(organizerRequests)
    .where(and(eq(organizerRequests.accountId, w.accountId), eq(organizerRequests.mailboxId, mailboxId)));
  return rows.sort((a, b) => b.decidedAt.getTime() - a.decidedAt.getTime())[0]!.id;
}

/** The organizer's build stops taking changes to the settings. */
async function takesNone(w: World, mailboxId: string): Promise<void> {
  await w.db.update(mailboxes).set({ organizedByCapabilities: "requests" }).where(eq(mailboxes.id, mailboxId));
}
const STUDIO_REFUSED = { state: "refused", holder: "the studio", refusal: "unreadable" };

/** The organizer answers a minute later. */
async function answer(w: World, id: string, verdict: "applied" | "refused"): Promise<void> {
  const at = new Date(w.ctx.now().getTime() + 60_000);
  await w.db.transaction(async (tx) => {
    await markRequestsSent(tx, [id], at);
    if (verdict === "applied") await markRequestsApplied(tx, [id], at);
    else await markRequestsRefused(tx, [id], "invalid_payload", at);
  });
}

/** This install once organized the mailbox and kept its row; now another one does. */
async function reader(): Promise<World> {
  const w = await makeCtx();
  await away.put(w.ctx, OLD);
  await hold(w, w.mailboxId);
  return w;
}
const later = (w: World, ms: number) => ({ ...w.ctx, now: () => new Date(w.ctx.now().getTime() + ms) });

describe("the away page of an account organized elsewhere", () => {
  it("shows the responder its organizer published, not the row this install once held", async () => {
    const w = await reader();
    await publish(w, w.mailboxId, PUBLISHED);
    const shown = await away.pane(w.ctx);
    expect(shown).toMatchObject(PUBLISHED);
    expect(shown).not.toHaveProperty("asked");
    expect(shown).not.toHaveProperty("change");
    // Whoever sends still reads this install's own row, untouched.
    expect(await away.get(w.ctx)).toMatchObject(OLD);
  });

  it("says off where the organizer never set one", async () => {
    const w = await makeCtx();
    await away.put(w.ctx, { enabled: true, body: "old words" });
    await hold(w, w.mailboxId);
    await publish(w, w.mailboxId, null);
    expect(await away.pane(w.ctx)).toMatchObject({ enabled: false, body: null, piles: ["INBOX"] });
  });

  it("keeps showing the responder in force while a change waits, and says what was asked", async () => {
    const w = await reader();
    await publish(w, w.mailboxId, PUBLISHED);
    expect((await away.put(w.ctx, EDIT)).pending).toBe(true);
    const shown = await away.pane(w.ctx);
    expect(shown).toMatchObject({ ...PUBLISHED, change: { state: "asked" } });
    expect(shown.asked).toEqual({ ...EDIT, startsAt: null, endsAt: null });
    // The organizer's copy is read again meanwhile: an older app watches this instant for its own answer.
    await publish(w, w.mailboxId, { ...PUBLISHED, throttle: "always" }, { at: new Date(w.ctx.now().getTime() + HOUR) });
    const again = await away.pane(w.ctx);
    expect(again.throttle).toBe("always");
    expect(again.updatedAt).toBe(shown.updatedAt);
  });

  it("shows an acknowledged change at once, until the organizer's copy carries it or a day is nearly over", async () => {
    const w = await reader();
    await publish(w, w.mailboxId, PUBLISHED, { applied: [] });
    await away.put(w.ctx, EDIT);
    const before = await away.pane(w.ctx);
    const id = await newest(w);
    await answer(w, id, "applied");
    const shown = await away.pane(w.ctx);
    expect(shown).toMatchObject({ ...EDIT, change: { state: "applied" } });
    expect(shown).not.toHaveProperty("asked");
    expect(shown.updatedAt).not.toBe(before.updatedAt);

    // The copy names the change and says something else by now: another device came after it.
    await publish(w, w.mailboxId, { ...PUBLISHED, body: "Changed since." }, { applied: [id] });
    expect((await away.pane(w.ctx)).body).toBe("Changed since.");
    // A copy that names no changes is believed again after 23 hours.
    await publish(w, w.mailboxId, PUBLISHED);
    expect((await away.pane(w.ctx)).body).toBe("Back on Tuesday.");
    expect((await away.pane(later(w, 23 * HOUR + 1))).body).toBe("Away until Friday.");
  });

  it("leaves a refused change out of what is in force", async () => {
    const w = await reader();
    await publish(w, w.mailboxId, PUBLISHED);
    await away.put(w.ctx, EDIT);
    await answer(w, await newest(w), "refused");
    const shown = await away.pane(w.ctx);
    expect(shown).toMatchObject({ ...PUBLISHED, change: { state: "refused" } });
    expect(shown).not.toHaveProperty("asked");
  });

  it("does not carry an answer of the last organizer over to the next one", async () => {
    const w = await reader();
    await publish(w, w.mailboxId, PUBLISHED);
    await away.put(w.ctx, EDIT);
    await answer(w, await newest(w), "applied");
    await hold(w, w.mailboxId, "the new laptop", new Date(w.ctx.now().getTime() + HOUR));
    expect((await away.pane(w.ctx)).body).toBe("Away until Friday.");
  });

  it("without any copy an acknowledged change stands until another organizer takes the mailbox over", async () => {
    const w = await reader();
    await away.put(w.ctx, EDIT);
    await answer(w, await newest(w), "applied");
    expect(await away.pane(w.ctx)).toMatchObject(EDIT);
    // Nothing newer is known, and this install's own row says nothing about who gets a reply there.
    expect((await away.pane(later(w, 30 * HOUR))).body).toBe(EDIT.body);
    await hold(w, w.mailboxId, "the new laptop", new Date(w.ctx.now().getTime() + HOUR));
    expect(await away.pane(later(w, 2 * HOUR))).toMatchObject(OLD);
  });

  it("an app that watches the row's instant alone is not told of a change only one of two organizers took", async () => {
    const w = await reader();
    const other = await second(w, "the studio");
    await away.put(w.ctx, EDIT);
    const waiting = await away.pane(w.ctx);
    expect(waiting.change?.state).toBe("asked");
    await answer(w, await newest(w), "applied");
    const half = await away.pane(w.ctx);
    expect(half.change?.state).toBe("asked");
    expect(half.asked).toMatchObject(EDIT);
    expect(half.updatedAt).toBe(waiting.updatedAt);
    // Nor by the row: nobody knows what the other one sends until it answers.
    expect(half).toMatchObject(OLD);
    await answer(w, await newest(w, other), "applied");
    const both = await away.pane(w.ctx);
    expect(both).toMatchObject({ ...EDIT, change: { state: "applied" } });
    expect(both.updatedAt).not.toBe(waiting.updatedAt);
  });

  it("a request that one of two organizers never answered is not called applied, nor shown as in force", async () => {
    const w = await reader();
    const other = await second(w, "the studio");
    await away.put(w.ctx, EDIT);
    await answer(w, await newest(w), "applied");
    await w.db.update(organizerRequests).set({ state: "expired", resolvedAt: w.ctx.now() })
      .where(eq(organizerRequests.id, await newest(w, other)));
    const shown = await away.pane(w.ctx);
    expect(shown).toMatchObject(OLD);
    expect(shown).not.toHaveProperty("change");
  });

  it("names the organizer whose build takes no change, once the others have answered", async () => {
    const w = await reader();
    const other = await second(w, "the studio");
    await takesNone(w, other);
    const put = await away.put(w.ctx, EDIT);
    expect(put.travel?.refused).toHaveLength(1);
    expect((await away.pane(w.ctx)).change?.state).toBe("asked");
    await answer(w, await newest(w), "applied");
    expect((await away.pane(w.ctx)).change).toEqual(STUDIO_REFUSED);
    expect(await away.pane(later(w, 25 * HOUR))).not.toHaveProperty("change");
    // CONTROL: whoever holds the mailbox later was never asked and refused nothing.
    await hold(w, other, "the attic", new Date(w.ctx.now().getTime() + HOUR));
    expect((await away.pane(w.ctx)).change?.state).toBe("applied");
  });

  it("an organizer that took the change before and takes no more is named for the one right after it", async () => {
    const w = await reader();
    const other = await second(w, "the studio");
    await away.put(w.ctx, EDIT);
    await answer(w, await newest(w), "applied");
    await answer(w, await newest(w, other), "applied");
    await takesNone(w, other);
    const soon = later(w, 3_000);
    await away.put(soon, { ...EDIT, enabled: false });
    await answer(w, await newest(w), "applied");
    expect((await away.pane(soon)).change).toEqual(STUDIO_REFUSED);
  });

  it("a change that still waits at an organizer does not speak for the newest one it was not sent", async () => {
    const w = await reader();
    const other = await second(w, "the studio");
    await away.put(w.ctx, EDIT);
    await answer(w, await newest(w), "applied");
    await takesNone(w, other);
    const next = later(w, HOUR);
    await away.put(next, { ...EDIT, body: "Back on Sunday." });
    await answer(w, await newest(w), "applied");
    const shown = await away.pane(next);
    expect(shown.change).toEqual(STUDIO_REFUSED);
    expect(shown).not.toHaveProperty("asked");
  });

  it("a mailbox this install is taking over refused nothing", async () => {
    const w = await reader();
    await second(w, "the studio");
    await w.db.update(mailboxes).set({ takeoverAuthorizedAt: w.ctx.now(), takeoverIntent: "takeover" })
      .where(eq(mailboxes.id, w.mailboxId));
    await away.put(w.ctx, EDIT);
    const [sent] = await w.db.select().from(organizerRequests).where(eq(organizerRequests.accountId, w.accountId));
    await answer(w, sent!.id, "applied");
    const { change } = await readProfileChange(w.db as never, w.accountId, "awayResponder", w.ctx.now());
    expect(change?.state).toBe("applied");
  });

  it("shows a save made while this install takes over, and until then what the organizer holds", async () => {
    const w = await reader();
    await publish(w, w.mailboxId, PUBLISHED);
    await w.db.update(mailboxes).set({ takeoverAuthorizedAt: w.ctx.now(), takeoverIntent: "takeover" })
      .where(eq(mailboxes.id, w.mailboxId));
    await w.db.update(awayResponders).set({ updatedAt: new Date(w.ctx.now().getTime() - HOUR) });
    expect(await away.pane(w.ctx)).toMatchObject(PUBLISHED);
    const saved = later(w, 60_000);
    expect((await away.put(saved, EDIT)).pending).toBeUndefined();
    expect(await away.pane(saved)).toMatchObject(EDIT);
  });

  it("two mailboxes at one organizer say its newest word", async () => {
    const w = await reader();
    const other = await second(w, "ohmail Cloud");
    await publish(w, w.mailboxId, PUBLISHED, { at: new Date("2026-09-01T10:00:00.000Z") });
    await publish(w, other, { ...PUBLISHED, body: "Newer." }, { at: new Date("2026-09-02T10:00:00.000Z") });
    expect((await away.pane(w.ctx)).body).toBe("Newer.");
  });

  it("two organizers that differ leave the row as it stands here: one switch cannot say both", async () => {
    const w = await reader();
    const other = await second(w, "the studio");
    await publish(w, w.mailboxId, PUBLISHED);
    await publish(w, other, { ...PUBLISHED, enabled: false });
    expect(await away.pane(w.ctx)).toMatchObject(OLD);
    // The same responder, its piles written in another order.
    await publish(w, other, { ...PUBLISHED, piles: [...PUBLISHED.piles].reverse() });
    expect(await away.pane(w.ctx)).toMatchObject(PUBLISHED);
  });

  it("two installs that carry one name are two organizers", async () => {
    const w = await reader();
    const other = await second(w, "ohmail");
    await hold(w, w.mailboxId, "ohmail", null, "install-a");
    await hold(w, other, "ohmail", null, "install-b");
    await publish(w, w.mailboxId, PUBLISHED, { at: new Date("2026-09-01T10:00:00.000Z") });
    await publish(w, other, { ...PUBLISHED, enabled: false }, { at: new Date("2026-09-02T10:00:00.000Z") });
    expect(await away.pane(w.ctx)).toMatchObject(OLD);
    await hold(w, other, "ohmail", null, "install-a");
    expect((await away.pane(w.ctx)).enabled).toBe(false);
    expect((await away.pane(w.ctx)).body).toBe(PUBLISHED.body);
  });

  it("CONTROL: an install that organizes one of the mailboxes answers its own row alone", async () => {
    const w = await makeCtx();
    await away.put(w.ctx, OLD);
    await publish(w, await second(w, "the studio"), PUBLISHED);
    expect(await away.pane(w.ctx)).toEqual(await away.get(w.ctx));
    expect((await w.db.select().from(awayResponders)).length).toBe(1);
  });
});

describe("a responder another build states", () => {
  it("reads what it does not know as the narrow choice, and nothing at all from a broken one", () => {
    expect(statedAway({ ...PUBLISHED, audience: "friends", throttle: "hourly" }))
      .toMatchObject({ audience: "screened_in", throttle: "per_day" });
    expect(statedAway({ enabled: true, body: "Away." })).toMatchObject({ piles: ["INBOX"], startsAt: null });
    expect(statedAway({ ...PUBLISHED, audience: "screened_in", piles: ["INBOX", "ohmail/Screener"] })?.piles).toEqual(["INBOX"]);
    expect(statedAway({ ...PUBLISHED, piles: ["ohmail/Reads", "INBOX"] })?.piles).toEqual(["INBOX", "ohmail/News"]);
    expect(statedAway({ ...PUBLISHED, endsAt: "someday" })).toBeNull();
    // Every install that imports it refuses a window that ends before it begins.
    expect(statedAway({ ...PUBLISHED, startsAt: "2026-09-12T10:00:00.000Z", endsAt: "2026-09-11T10:00:00.000Z" })).toBeNull();
    expect(statedAway({ ...PUBLISHED, piles: "all" })).toBeNull();
    expect(statedAway(null)).toBeNull();
  });
});

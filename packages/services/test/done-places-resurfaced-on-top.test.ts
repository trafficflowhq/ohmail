import { describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import { messageStates, messages } from "@trafficflow/db";
import { MessageService, TriageService } from "../src/index.js";
import { makeCtx, seedMessage } from "./helpers.js";

/**
 * DONE ON A RESURFACED LETTER PUTS IT AT THE TOP OF EARLIER (2026-12-07). A letter that came back
 * and is released with Done was dealt with just now, so Earlier places it by that moment, not by
 * the day it first arrived. The place is shared state (`open_read_at`, the one key Earlier is
 * ordered by besides arrival), written by the server in the read's own transaction, so every
 * device that syncs draws the same order (`test/done-top-second-device.test.ts`). PGlite here; the
 * real-Postgres half is `read-order.pg.test.ts`.
 */

const NOW = new Date(Date.UTC(2026, 11, 7, 10, 0, 0));
const ms = (d: Date | null | undefined): number | null => (d == null ? null : d.getTime());

type World = Awaited<ReturnType<typeof makeCtx>>;

/** Two read letters in the Ohbox: `older` arrived on 3 Dec, `newer` on 6 Dec. */
async function twoReadLetters(w: World): Promise<{ older: string; newer: string }> {
  const older = await seedMessage(w.db, w.accountId, w.mailboxId, {
    folder: "INBOX", unread: false, subject: "older", date: new Date(Date.UTC(2026, 11, 3, 17, 13, 0)),
  });
  const newer = await seedMessage(w.db, w.accountId, w.mailboxId, {
    folder: "INBOX", unread: false, subject: "newer", date: new Date(Date.UTC(2026, 11, 6, 8, 50, 0)),
  });
  return { older, newer };
}

async function openReadOf(w: World, id: string): Promise<Date | null> {
  const [row] = await w.db.select({ openReadAt: messages.openReadAt }).from(messages)
    .where(and(eq(messages.id, id), eq(messages.accountId, w.accountId)));
  return (row?.openReadAt as Date | null | undefined) ?? null;
}

async function stateOf(w: World, id: string): Promise<string | null> {
  const [row] = await w.db.select({ state: messageStates.state }).from(messageStates)
    .where(eq(messageStates.messageId, id));
  return row?.state ?? null;
}

describe("Done on a resurfaced letter places it at the top of Earlier, on the server", () => {
  it("the deliberate read that spends the pin stamps open_read_at at the read's instant", async () => {
    const w = await makeCtx(NOW);
    const { older } = await twoReadLetters(w);
    await new TriageService().setState(w.ctx, older, { state: "resurfaced" });
    expect(await openReadOf(w, older), "the premise: a pin holds no place").toBeNull();

    await new MessageService().markSeen(w.ctx, { ids: [older], unread: false });

    expect(await stateOf(w, older), "the pin is spent").toBe("none");
    expect(ms(await openReadOf(w, older)), "Done placed the letter at the moment it was done").toBe(NOW.getTime());
  });

  it("the single PATCH's deliberate read places it too", async () => {
    const w = await makeCtx(NOW);
    const { older } = await twoReadLetters(w);
    await new TriageService().setState(w.ctx, older, { state: "resurfaced" });
    await new MessageService().patch(w.ctx, older, { unread: false });
    expect(await stateOf(w, older)).toBe("none");
    expect(ms(await openReadOf(w, older))).toBe(NOW.getTime());
  });

  it("two Done presses in one millisecond keep their order: the second stands above the first", async () => {
    // The clock does not move between the presses (one server millisecond): the batch read's Done of
    // the newer letter, then the single PATCH's Done of the older one. Each place lands above every
    // place the account holds, so the later press is the higher place and Earlier keeps it first.
    const w = await makeCtx(NOW);
    const { older, newer } = await twoReadLetters(w);
    const triage = new TriageService();
    await triage.setState(w.ctx, newer, { state: "resurfaced" });
    await triage.setState(w.ctx, older, { state: "resurfaced" });
    const svc = new MessageService();
    await svc.markSeen(w.ctx, { ids: [newer], unread: false });
    await svc.patch(w.ctx, older, { unread: false });
    const first = ms(await openReadOf(w, newer))!;
    const second = ms(await openReadOf(w, older))!;
    expect(first).toBe(NOW.getTime());
    expect(second, "the second Done tied the first and fell under it by arrival").toBeGreaterThan(first);
  });

  it("a glance reads the pinned letter and places nothing: the pin stands", async () => {
    const w = await makeCtx(NOW);
    const { older } = await twoReadLetters(w);
    await new TriageService().setState(w.ctx, older, { state: "resurfaced" });
    await new MessageService().markSeen(w.ctx, { ids: [older], unread: false, via: "glance" });
    expect(await stateOf(w, older)).toBe("resurfaced");
    expect(await openReadOf(w, older)).toBeNull();
  });

  it("the plain case: a read of a letter that was never resurfaced places nothing", async () => {
    const w = await makeCtx(NOW);
    const { older } = await twoReadLetters(w);
    await w.db.update(messages).set({ unread: true, lastReadAt: null }).where(eq(messages.id, older));
    await new MessageService().markSeen(w.ctx, { ids: [older], unread: false });
    expect(await openReadOf(w, older), "an ordinary read keeps arrival order").toBeNull();
  });

  it("Undo re-pins it, and the re-pin takes the place away again", async () => {
    const w = await makeCtx(NOW);
    const { older } = await twoReadLetters(w);
    const triage = new TriageService();
    await triage.setState(w.ctx, older, { state: "resurfaced" });
    await new MessageService().markSeen(w.ctx, { ids: [older], unread: false });
    expect(await openReadOf(w, older)).toBeInstanceOf(Date);
    await triage.setState(w.ctx, older, { state: "resurfaced" });
    expect(await stateOf(w, older)).toBe("resurfaced");
    expect(await openReadOf(w, older)).toBeNull();
  });
});

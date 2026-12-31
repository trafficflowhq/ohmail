import { describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { bindDb, drafts } from "@trafficflow/db";
import { runScheduledSendPass, SCHEDULED_FILES_PLAIN } from "@trafficflow/services/mail";
import type { OutboundMessage, SendAdapter } from "@trafficflow/core/mail";
import { apiRoutes, createApp, type ApiDeps } from "../src/index.js";
import { FIXED_NOW, makeDeps, seedBody, seedMailbox, seedMessage, seedSession } from "./helpers.js";

/**
 * A REPLY PLANNED FOR LATER DATES THE LETTER IT QUOTES AS ITS WRITER READS IT: the press states the clock, the appointment
 * keeps it, and the pass that sends hours later writes the date on it, as a letter sent at once does.
 */
const app = createApp(apiRoutes);
const HOUR = 3_600_000;
const CLOCK = { forwardZone: "Europe/Zurich", forwardLocale: "de-CH" };

async function world() {
  const { db, deps: base } = await makeDeps(FIXED_NOW);
  const deps = { ...base, services: { ...base.services!, scheduledFiles: SCHEDULED_FILES_PLAIN } };
  const s = await seedSession(db, { now: FIXED_NOW });
  const mailboxId = await seedMailbox(db, { accountId: s.accountId, address: "mila@atelier.example" });
  // 06:00 in UTC is 08:00 in Zurich in September.
  const original = await seedMessage(db, {
    accountId: s.accountId, mailboxId, subject: "Plan", fromAddress: "lena@atelier.example",
    date: new Date(Date.UTC(2026, 8, 26, 6)), nativeLocator: { folder: "INBOX", ref: "42:7" },
  });
  await seedBody(db, { messageId: original.id, text: "Here is the plan.", html: null });
  const [draft] = await db.insert(drafts).values({
    accountId: s.accountId, mailboxId, subject: "Plan", body: "Noon works for me.",
    to: [{ name: null, address: "lena@atelier.example" }], status: "draft", inReplyToMessageId: original.id,
    createdAt: FIXED_NOW, updatedAt: FIXED_NOW,
  }).returning();
  const sendAt = new Date(FIXED_NOW.getTime() + HOUR).toISOString();
  const ask = async (method: string, door: string, body?: unknown): Promise<number> => (await app.handle(
    new Request(`http://localhost/drafts/${draft!.id}/${door}`, {
      method, headers: { authorization: `Bearer ${s.token}`, "content-type": "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    }), { ...(deps as ApiDeps), session: null },
  )).status;
  const row = async () => (await db.select().from(drafts).where(eq(drafts.id, draft!.id)))[0]!;
  const leaves = async (): Promise<string> => {
    const delivered: OutboundMessage[] = [];
    const openSendAdapter = async (): Promise<SendAdapter> => ({
      async send(msg: OutboundMessage) { delivered.push(msg); return { providerMessageId: msg.messageId! }; },
      async messageInSent() { return false; },
      async close() { /* nothing to close */ },
    });
    const pass = await runScheduledSendPass(bindDb(db, { account: null }), {
      openSendAdapter, now: () => new Date(FIXED_NOW.getTime() + HOUR + 30_000),
    });
    expect(pass.sent).toBe(1);
    return delivered[0]!.text ?? "";
  };
  return { ask, row, leaves, sendAt, db, id: draft!.id };
}

describe("a reply planned for later quotes on its writer's clock", () => {
  it("it names the hour the letter had on screen", async () => {
    const w = await world();
    expect(await w.ask("POST", "schedule", { sendAt: w.sendAt, ...CLOCK })).toBe(200);
    const text = await w.leaves();
    expect(text).toContain("08:00");
    expect(text).not.toContain("06:00");
  });

  it("with files of its own the appointment keeps the clock as well", async () => {
    const w = await world();
    const attachments = [{ filename: "map.txt", contentType: "text/plain", contentBase64: Buffer.from("map").toString("base64") }];
    expect(await w.ask("POST", "schedule-with-files", { sendAt: w.sendAt, attachments, ...CLOCK })).toBe(200);
    expect((await w.row()).sendClock).toContain("Europe/Zurich");
  });

  it("an unreadable clock refuses nothing, and the date is written in UTC as from a client that states none", async () => {
    const w = await world();
    expect(await w.ask("POST", "schedule", { sendAt: w.sendAt, forwardZone: "Nowhere/At all", forwardLocale: 7 })).toBe(200);
    expect((await w.row()).sendClock).toBeNull();
    expect(await w.leaves()).toContain("06:00 UTC");
  });

  it("a zone the sending server does not know holds no letter back: the date is written in UTC", async () => {
    const w = await world();
    await w.ask("POST", "schedule", { sendAt: w.sendAt, ...CLOCK });
    const { sendKey } = await w.row();
    await w.db.update(drafts).set({ sendClock: `${sendKey}\nEurope/Atlantis\nde-CH` }).where(eq(drafts.id, w.id));
    expect(await w.leaves()).toContain("06:00 UTC");
  });

  it("the clock is one appointment's own: taken off with it, and nothing to one made without", async () => {
    const w = await world();
    await w.ask("POST", "schedule", { sendAt: w.sendAt, ...CLOCK });
    const kept = (await w.row()).sendClock;
    await w.ask("DELETE", "schedule");
    expect((await w.row()).sendClock).toBeNull();
    expect(await w.ask("POST", "schedule", { sendAt: w.sendAt })).toBe(200);
    // What an earlier appointment left there, as a server that does not know the column leaves it.
    await w.db.update(drafts).set({ sendClock: kept }).where(eq(drafts.id, w.id));
    expect(await w.leaves()).toContain("06:00 UTC");
  });
});

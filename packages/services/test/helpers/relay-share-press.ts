import { expect } from "vitest";
import { eq } from "drizzle-orm";
import { messageBodies, contacts, folderState, learningSignals, rules } from "@trafficflow/db";
import { ScreenerService } from "../../src/screener-service.js";
import type { ServiceContext } from "../../src/context.js";
import { seedMessage } from "../helpers.js";

export async function pressShare(ctx: ServiceContext, mailboxId: string) {
  const { accountId } = ctx;
  const db = ctx.db as unknown as Parameters<typeof seedMessage>[0];
  const from = ["notifications", "adobe.com"].join("@");
  const held = (fromName: string) => seedMessage(db, accountId, mailboxId, { from, fromName, authVerdict: "pass" });
  const pressed = await held("Alex (via Adobe Acrobat)");
  const other = await held("Sam (via Adobe Acrobat)");
  const invoice = await held("Adobe Billing");
  const service = new ScreenerService({});
  const folder = async (id: string) => (await db.select().from(folderState).where(eq(folderState.messageId, id)))[0]!.desiredFolder;
  const result = await service.decide(ctx, pressed, { decision: "yes" });
  expect(result).toMatchObject({ createdRuleId: null, createdRule: null, retargetedRules: [] });
  expect(await folder(pressed)).toBe("INBOX");
  expect(await folder(other)).toBe("ohmail/Screener");
  expect(await folder(invoice)).toBe("ohmail/Screener");
  expect(await db.select().from(rules).where(eq(rules.accountId, accountId))).toHaveLength(0);
  expect(await db.select().from(contacts).where(eq(contacts.accountId, accountId))).toHaveLength(0);
  expect(await db.select().from(learningSignals).where(eq(learningSignals.accountId, accountId))).toHaveLength(0);

  await service.decide(ctx, invoice, { decision: "yes" });
  expect(await folder(invoice)).toBe("INBOX");
  expect(await folder(other)).toBe("ohmail/Screener");
  expect(await db.select().from(rules).where(eq(rules.accountId, accountId))).toHaveLength(1);
}

export async function pressSharer(ctx: ServiceContext, mailboxId: string, decision: "yes" | "no", provider: "Drive" | "Adobe") {
  const { accountId } = ctx;
  const db = ctx.db as unknown as Parameters<typeof seedMessage>[0];
  const from = (provider === "Drive" ? ["drive-shares-dm-noreply", "google.com"] : ["message", "adobe.com"]).join("@");
  const sharer = ["alex", "outside.example"].join("@");
  const seed = (name: string) => seedMessage(db, accountId, mailboxId, { from, fromName: name + " via " + provider, authVerdict: "pass" });
  const id = await seed("Alex");
  const other = await seed("Sam");
  await db.insert(messageBodies).values({ accountId, messageId: id, text: "", headers: { "reply-to": ["Alex <" + sharer + ">"] } });
  const result = await new ScreenerService({}).decide(ctx, id, { decision });
  const destination = decision === "yes" ? "INBOX" : "ohmail/Screened";
  expect(result).toMatchObject({ createdRuleId: null, createdRule: null, retargetedRules: [] });
  for (const table of [rules, contacts, learningSignals]) {
    expect(await db.select().from(table).where(eq(table.accountId, accountId))).toHaveLength(0);
  }
  const folder = async (key: string) => (await db.select().from(folderState).where(eq(folderState.messageId, key)))[0]!.desiredFolder;
  expect(await folder(id)).toBe(destination);
  expect(await folder(other)).toBe("ohmail/Screener");
}

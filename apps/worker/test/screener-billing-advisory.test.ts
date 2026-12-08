import { eq } from "drizzle-orm";
import { describe, expect, it, vi } from "vitest";
import { folderState, messages, routingDecisions, storeScreenerSuggestion } from "@trafficflow/db";
import { screenerAutoActPass } from "@ohmail/organizer/screener-auto-act";
import { screenerAutoSuggestPass } from "@ohmail/organizer/screener-auto-suggest";
import { held, NOW, world, type World } from "./_auto-suggest-world.js";

const RECEIPTS = { destination: "ohmail/Receipts", confidence: 0.8, rationale: "An invoice.", spam: false } as const;

async function invoice(scope: World, from: string, fromName: string, authVerdict: string) {
  const id = await held(scope, from, 1);
  await scope.db.update(messages).set({
    fromName, authVerdict, subject: "Letzte Erinnerung: Ihre Rechnung ist überfällig",
  }).where(eq(messages.id, id));
  return id;
}

async function automaticAdvice(scope: World) {
  const ask = vi.fn(async () => RECEIPTS);
  const result = await screenerAutoSuggestPass(scope.db, {
    accountId: scope.accountId, classifier: { screen: ask, classify: ask }, unmetered: true, now: () => NOW,
  });
  expect(result.bought).toBe(1);
}

async function staysHeld(scope: World, id: string, denyBar?: number) {
  const act = await screenerAutoActPass(scope.db, {
    accountId: scope.accountId, consent: { stillGiven: async () => true }, now: () => NOW, denyBar,
  });
  const [placement] = await scope.db.select().from(folderState).where(eq(folderState.messageId, id));
  expect({ filed: act.filed, failed: act.failed, folder: placement?.desiredFolder }).toEqual({
    filed: 0, failed: 0, folder: "ohmail/Screener",
  });
}

describe("automatic action on first-contact billing advice", () => {
  it("keeps an abbreviated-domain invoice in review with the model's Receipts advice", async () => {
    const scope = await world();
    const id = await invoice(scope, "office@lw-zh.example", "Linden Werkstatt Abrechnung", "pass");
    await automaticAdvice(scope);
    await staysHeld(scope, id);
    const [row] = await scope.db.select().from(routingDecisions).where(eq(routingDecisions.messageId, id));
    expect(row?.destination).toBe(RECEIPTS.destination);
  });

  it("does not act on an unknown company even when the filing threshold is below the advisory cap", async () => {
    const scope = await world();
    const id = await invoice(scope, "office@unrelated.example", "Velunora Abrechnung", "fail");
    await automaticAdvice(scope);
    await staysHeld(scope, id, 0.65);
    const [row] = await scope.db.select().from(routingDecisions).where(eq(routingDecisions.messageId, id));
    expect(row?.destination).toBe("ohmail/Quarantine");
    expect(row?.confidence).toBeCloseTo(0.7);
  });

  it.each([
    { senderReason: "impersonation", authVerdict: "unavailable" },
    { senderReason: "billing_advisory", authVerdict: "fail" },
    { senderReason: "billing_advisory", authVerdict: "pass" },
  ])("keeps the $senderReason invoice with $authVerdict beside a newer advised letter", async ({ senderReason, authVerdict }) => {
    const scope = await world();
    const from = "office@unrelated.example";
    const id = await invoice(scope, from, "Velunora Abrechnung", authVerdict);
    const advice = {
      accountId: scope.accountId, confidence: 0.95, rationale: "",
      destination: "ohmail/Quarantine", spam: true,
    };
    const older = await storeScreenerSuggestion(scope.db, { ...advice, messageId: id, senderReason });
    await scope.db.update(routingDecisions).set({ createdAt: NOW }).where(eq(routingDecisions.id, older));
    const newer = await held(scope, from, 2);
    await scope.db.update(messages).set({ authVerdict: "pass" }).where(eq(messages.id, newer));
    await storeScreenerSuggestion(scope.db, { ...advice, messageId: newer, senderReason: "none" });
    await staysHeld(scope, id);
  });

  it.each([
    { senderReason: "impersonation", authVerdict: "pass" },
    { senderReason: "impersonation", authVerdict: "fail" },
    { senderReason: null, authVerdict: "pass" },
    { senderReason: null, authVerdict: "fail" },
  ])("leaves held billing mail with auth $authVerdict and advice $senderReason out of a newer decision", async ({ senderReason, authVerdict }) => {
    const scope = await world();
    const from = "office@unrelated.example";
    const id = await invoice(scope, from, "Velunora Abrechnung", authVerdict);
    const advice = {
      accountId: scope.accountId, confidence: 0.95, rationale: "",
      destination: "ohmail/Quarantine", spam: true,
    };
    if (senderReason) {
      const older = await storeScreenerSuggestion(scope.db, { ...advice, messageId: id, senderReason });
      await scope.db.update(routingDecisions).set({ createdAt: NOW }).where(eq(routingDecisions.id, older));
    }
    const newer = await held(scope, from, 2);
    await scope.db.update(messages).set({ authVerdict: "pass" }).where(eq(messages.id, newer));
    await storeScreenerSuggestion(scope.db, { ...advice, messageId: newer, senderReason: "none" });
    await staysHeld(scope, id);
  });

  it("files the verified urgent brand letter alone without promoting a standing rule", async () => {
    const scope = await world();
    const from = "notice@unrelated.example";
    const id = await invoice(scope, from, "PayPal Billing", "pass");
    const neighbour = await held(scope, from, 2);
    await scope.db.update(messages).set({ authVerdict: "pass" }).where(eq(messages.id, neighbour));
    await storeScreenerSuggestion(scope.db, {
      accountId: scope.accountId, messageId: id, senderReason: "impersonation", confidence: 0.95,
      rationale: "", destination: "ohmail/Quarantine", spam: true,
    });
    const result = await screenerAutoActPass(scope.db, {
      accountId: scope.accountId, consent: { stillGiven: async () => true }, now: () => NOW,
    });
    expect(result).toMatchObject({ filed: 0, kept: 1, failed: 0 });
    const folderOf = async (messageId: string) => (await scope.db.select({ folder: folderState.desiredFolder })
      .from(folderState).where(eq(folderState.messageId, messageId)))[0]?.folder;
    expect(await folderOf(id)).toBe("ohmail/Quarantine");
    expect(await folderOf(neighbour)).toBe("ohmail/Screener");
  });

  it.each(["impersonation", "billing_advisory"])("does not reuse a stored high-confidence %s from an unknown company", async (senderReason) => {
    const scope = await world();
    const id = await invoice(scope, "office@lw-zh.example", "Linden Werkstatt Abrechnung", "pass");
    await storeScreenerSuggestion(scope.db, {
      accountId: scope.accountId, messageId: id, destination: "ohmail/Quarantine",
      confidence: 0.95, rationale: "", spam: true, senderReason,
    });
    await staysHeld(scope, id);
  });
});

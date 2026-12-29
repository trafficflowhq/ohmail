import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { makeTestDb } from "@trafficflow/db/testing";
import {
  clientIdempotencyKey, drafts, mailboxes, messageBodies, messageInstances, messages, threads, type RefundObligation,
} from "@trafficflow/db";
import { makeSonnetDrafter, ModelDeclinedError, type AnthropicLike, type DraftPort } from "@trafficflow/core";
import { dbFor, DraftingService, type ServiceContext } from "../src/index.js";
import { fakeSpendPort } from "./helpers/spend-port-fake.js";

/**
 * AN AI DRAFT ANSWERS THE LETTER AND NEVER REPEATS IT, through the real drafter with a model that is played: the request
 * it is sent, and what becomes of an answer that is a received letter.
 */
const NOW = new Date("2026-07-28T12:00:00.000Z");
const ME = "s.lindner@amt.example";
const SENDER = "m.vogt@verein.example";
const THANKS = "Liebe Frau Lindner\n\nHerzlichen Dank für die ausführlichen Erklärungen zur neuen Regelung, sie haben mir sehr "
  + "geholfen. Damit ist für mich alles klar, und ich werde die Unterlagen bis Ende Monat einreichen. Ich wünsche Ihnen einen "
  + "schönen Tag.\n\nFreundliche Grüsse\nMoritz Vogt";
const EXPLAINED = "Lieber Herr Vogt\n\nDie Frist beginnt mit dem Eingang der Unterlagen und dauert dreissig Tage.\n\nFreundliche Grüsse\nSabine Lindner";
const FORWARDED = "Guten Tag Frau Lindner\n\nHerr Vogt hat mich gebeten, Ihnen die Liste der Teilnehmenden zu schicken.\n\nBeste Grüsse\nKathrin Brandt";
const ANSWER = "Lieber Herr Vogt\n\nGern geschehen. Ich freue mich auf Ihre Unterlagen.\n\nFreundliche Grüsse\nSabine Lindner";

interface Asked { system: [{ text: string }]; messages: [{ content: string }] }
/** The model answers with these bodies in turn; the last one again for every further question. */
function model(...bodies: string[]) {
  const asked: { prompt: string; question: any }[] = [];
  const client: AnthropicLike = { messages: { async create(request, call) {
    const { system, messages: [{ content }] } = request as unknown as Asked;
    asked.push({ prompt: system[0].text, question: JSON.parse(content) });
    const json = JSON.stringify({ body: bodies[Math.min(asked.length, bodies.length) - 1], subject: "AW: Frist", rationale: "" });
    const listening = call as { onText?: (delta: string) => void } | undefined;
    for (const part of json.match(/[\s\S]{1,7}/g)!) listening?.onText?.(part);
    return { content: [{ type: "text", text: json }] };
  } } };
  return { asked, drafter: makeSonnetDrafter(client, { stream: true }) };
}

interface Letter { from: string; name?: string | null; text: string; html?: string; to?: string[]; at: number; folder?: string; header?: string }

/** A conversation as the account holds it: the person's explanation, a third person's letter, and the thanks on screen. */
async function conversation(extra: Letter[] = [], answered: Partial<Letter> = {}) {
  const db = await makeTestDb();
  const accountId = randomUUID();
  const [mailbox] = await db.insert(mailboxes).values({ accountId, provider: "imap", address: ME, sentFolder: "Sent" }).returning();
  const [thread] = await db.insert(threads).values({ accountId, subject: "Frist" }).returning();
  const here = { accountId, mailboxId: mailbox!.id };
  let uid = 0;
  const store = async (l: Letter) => {
    const [row] = await db.insert(messages).values({
      ...here, threadId: thread!.id, bodyHash: "h", dedupKey: randomUUID(), subject: "AW: Frist",
      snippet: l.text.replace(/\s+/g, " ").slice(0, 200), fromAddress: l.from, fromName: l.name ?? null,
      toAddresses: (l.to ?? [ME]).map((address) => ({ name: null, address })), messageIdHeader: l.header ?? `${randomUUID()}@post`,
      date: new Date(NOW.getTime() + l.at * 1000),
    }).returning();
    await db.insert(messageBodies).values({ accountId, messageId: row!.id, text: l.html ? "" : l.text, html: l.html ?? null });
    await db.insert(messageInstances).values({ ...here, messageId: row!.id, folder: l.folder ?? "INBOX", uidvalidity: 1n, uid: ++uid });
    return row!.id;
  };
  await store({ from: "k.brandt@verein.example", name: "Kathrin Brandt", text: FORWARDED, at: 1 });
  await store({ from: ME, name: "Sabine Lindner", text: EXPLAINED, to: [SENDER], at: 2, folder: "Sent" });
  for (const letter of extra) await store(letter);
  const id = await store({ from: SENDER, name: "Moritz Vogt", text: THANKS, at: 9, header: "thanks@post", ...answered });
  const ctx: ServiceContext = { db: dbFor(db, accountId), accountId, userId: null, now: () => NOW, requestId: "r" };
  return { ctx, db, id, stored: () => db.select({ body: drafts.body }).from(drafts).where(eq(drafts.accountId, accountId)) };
}

const svc = new DraftingService();
const paid = () => {
  const credits = fakeSpendPort();
  credits.exclusive();
  const owed: RefundObligation[] = [];
  const obligations = { owed, owe: async (debt: RefundObligation) => { owed.push(debt); }, settle: async () => undefined };
  return { credits, obligations, attemptKey: clientIdempotencyKey("one-press") };
};

describe("an answer that is a received letter", () => {
  it.each([
    ["the letter on screen", THANKS],
    ["an earlier letter of a third person", FORWARDED],
    ["a new text signed as the sender", "Guten Tag\n\nGern geschehen, das freut mich sehr.\n\nMoritz Vogt"],
  ])("is asked for once more and never stored: %s", async (_name, echo) => {
    const c = await conversation();
    const { asked, drafter } = model(echo, ANSWER);
    await svc.draftFromMessage(c.ctx, c.id, { drafter });
    expect(asked).toHaveLength(2);
    expect(asked[0]!.prompt).not.toContain("Your last answer was refused");
    expect(asked[1]!.prompt).toContain("Your last answer was refused");
    expect(asked[1]!.question).toEqual(asked[0]!.question);
    expect(await c.stored()).toEqual([{ body: ANSWER }]);
  });

  it("given back twice, is said as a declined draft: the credits are back, no word of it was shown and nothing is stored", async () => {
    const c = await conversation();
    const { asked, drafter } = model(THANKS);
    const { credits, obligations, attemptKey } = paid();
    const shown: string[] = [];
    const failure = await svc.proposeFromMessage(c.ctx, c.id, {
      drafter, credits, obligations, attemptKey, onPreview: (text) => shown.push(text),
    }).catch((err: unknown) => err);
    expect(failure).toMatchObject({ code: "ai_draft_declined", httpStatus: 422, retryable: false, details: { credits: "returned" } });
    expect(asked).toHaveLength(2);
    expect(credits.releases.map((release) => release.refund)).toEqual([true]);
    expect(shown).toEqual([]);
    expect(await c.stored()).toEqual([]);
  });

  it.each([
    ["before a word of it was shown", THANKS, /^Li/],
    ["after words of it were shown", `Hier ist mein Vorschlag für die Antwort.\n\n${THANKS}`, /^Hier/],
  ])("is charged once when the second answer stands, refused %s", async (_name, echo, begins) => {
    const c = await conversation();
    const { credits, obligations, attemptKey } = paid();
    const shown: string[] = [];
    const { proposal } = await svc.proposeFromMessage(c.ctx, c.id, {
      drafter: model(echo, ANSWER).drafter, credits, obligations, attemptKey, onPreview: (text) => shown.push(text),
    });
    expect(proposal.body).toBe(ANSWER);
    expect(credits.spends).toHaveLength(1);
    expect(credits.releases.filter((release) => release.refund)).toEqual([]);
    expect(obligations.owed).toEqual([]);
    expect(shown[0]).toMatch(begins);
    expect(shown.at(-1)).toBe(ANSWER);
    expect(shown.every((text) => ANSWER.startsWith(text))).toBe(echo === THANKS);
  });

  it.each([
    ["gives the letter back too", async () => ({ subject: "", body: THANKS, rationale: "" }), "ai_draft_declined"],
    ["fails", async () => { throw new Error("connection closed"); }, "ai_draft_failed"],
    ["fails after words of its own", async (_input, opts) => { opts?.onPreview?.("Lieber Herr Vogt\n\nGern"); throw new Error("connection closed"); }, "ai_draft_failed"],
    ["is cut off by the time that is left", () => new Promise<never>(() => undefined), "ai_draft_failed", 3_000],
    ["is cut off by its length", async () => { throw new ModelDeclinedError("max_tokens", null); }, "ai_draft_declined"],
    ["is declined", async () => { throw new ModelDeclinedError("refusal", null); }, "ai_draft_declined"],
  ] satisfies [string, DraftPort["draft"], string, number?][])("gives the credits back once where the second question %s, also after a preview", async (_name, again, code, budget?: number) => {
    const c = await conversation();
    const { credits, obligations, attemptKey } = paid();
    const idempotency = { key: "one-press", requestHash: "h", responseStatus: 202, response: () => ({}) };
    const first = model(`Hier ist mein Vorschlag für die Antwort.\n\n${THANKS}`).drafter;
    const shown: string[] = [];
    const service = new DraftingService(undefined, undefined, budget === undefined ? {} : {
      invocationBudgetMs: budget, admission: { spendCallCeilingMs: 0, minModelMs: 0, closeReserveMs: 0 },
    });
    const press = (drafter: DraftPort) => service.proposeFromMessage(c.ctx, c.id, {
      drafter, credits, obligations, attemptKey, idempotency, onPreview: (text) => shown.push(text),
    });
    await expect(press({ draft: (input, opts) => input.repeated ? again(input, opts) : first.draft(input, opts) }))
      .rejects.toMatchObject({ code, details: { credits: "returned" } });
    expect(shown[0]).toMatch(/^Hier/);
    expect(credits.releases.map((release) => release.refund)).toEqual([true]);
    expect(obligations.owed).toHaveLength(1);

    expect((await press(model(ANSWER).drafter)).proposal.body).toBe(ANSWER);
    expect(credits.releases.filter((release) => release.refund)).toHaveLength(1);
    expect(obligations.owed).toHaveLength(1);
  });

  it("says that the credits come back later where the refund cannot be taken now, also after a preview", async () => {
    const c = await conversation();
    const { credits, obligations, attemptKey } = paid();
    credits.releasesAreLost();
    await expect(svc.proposeFromMessage(c.ctx, c.id, {
      drafter: model(`Hier ist mein Vorschlag für die Antwort.\n\n${THANKS}`).drafter, credits, obligations, attemptKey, onPreview: () => undefined,
    })).rejects.toMatchObject({ code: "ai_draft_declined", details: { credits: "owed" } });
    expect(obligations.owed).toHaveLength(1);
  });

  it("is not taken for one where an answer says the day, the hour and the room again", async () => {
    const c = await conversation([], { text: "Passt Ihnen Freitag, 12. März um 10 Uhr in Raum 4?" });
    const { credits, obligations, attemptKey } = paid();
    const answer = "Ja, Freitag, 12. März um 10 Uhr in Raum 4 passt mir.";
    const { asked, drafter } = model(answer);
    const { proposal } = await svc.proposeFromMessage(c.ctx, c.id, { drafter, credits, obligations, attemptKey, onPreview: () => undefined });
    expect(asked).toHaveLength(1);
    expect(proposal.body).toBe(answer);
    expect(credits.spends).toHaveLength(1);
  });

  it("is known by its whole text, also where only its preview was sent and its words stand in its markup alone", async () => {
    const c = await conversation([], { html: `<p>${THANKS.replaceAll("\n\n", "</p><p>").replaceAll("\n", "<br>")}</p>` });
    const { asked, drafter } = model(THANKS.slice(THANKS.indexOf("Herzlichen"), THANKS.indexOf("\n\nFreundliche")), ANSWER);
    await svc.draftFromMessage(c.ctx, c.id, { drafter });
    expect(asked).toHaveLength(2);
    expect(JSON.stringify(asked)).not.toContain("Ende Monat einreichen");
    expect(await c.stored()).toEqual([{ body: ANSWER }]);
  });

  it("is known by its excerpt, where that is all the model was given of a longer letter", async () => {
    const long = `${FORWARDED}\n\n${THANKS}\n\n${EXPLAINED}`;
    const c = await conversation([], { from: "mail@verein.example", name: null, text: long });
    const excerpt = long.replace(/\s+/g, " ").slice(0, 200);
    const { asked, drafter } = model(excerpt, ANSWER);
    await svc.draftFromMessage(c.ctx, c.id, { drafter });
    expect(asked[0]!.question.incoming.snippet).toBe(excerpt);
    expect(asked).toHaveLength(2);
    expect(await c.stored()).toEqual([{ body: ANSWER }]);
  });

  it("a letter that goes on after one the person sent from another address is signed with their name", async () => {
    const c = await conversation([], { from: "bini@home.example", name: "Bini Frei", to: [SENDER], folder: "Sent" });
    const goingOn = "Lieber Herr Vogt\n\nHaben Sie schon Zeit gefunden, die Unterlagen anzuschauen?\n\nBini Frei";
    const { asked, drafter } = model(goingOn);
    await svc.draftFromMessage(c.ctx, c.id, { drafter });
    expect(asked).toHaveLength(1);
    expect((await c.stored())[0]?.body).toMatch(/\nBini Frei$/);
  });
});

describe("a draft from the person's own words", () => {
  const quoted = `Moritz Vogt · 28. Juli\n${THANKS}\n\nSabine Lindner · 27. Juli\n${EXPLAINED}`;

  it("is asked with their words and without the letter an app sent beside them", async () => {
    const c = await conversation();
    const { asked, drafter } = model(ANSWER);
    await svc.draftFromText(c.ctx, { text: `Gern geschehen, bis bald.\n\n${quoted}`, inReplyToMessageId: c.id }, { drafter });
    expect(asked[0]!.question.own).toEqual({ text: "Gern geschehen, bis bald." });
  });

  it("answers the letter where the text holds nothing but the quoted conversation", async () => {
    const c = await conversation();
    const { asked, drafter } = model(ANSWER);
    await svc.draftFromText(c.ctx, { text: quoted, inReplyToMessageId: c.id }, { drafter });
    expect(asked).toHaveLength(1);
    expect(asked[0]!.question).not.toHaveProperty("own");
    expect(asked[0]!.prompt).toContain("Answer the incoming message");
    expect(await c.stored()).toEqual([{ body: ANSWER }]);
  });

  it("is never a letter with a heading in its own words, which an older app sent under a few typed ones", async () => {
    const moving = "Umzug unserer Werkstatt\nVon: zweiter Stock im Hauptgebäude\nNach: blaues Haus gegenüber dem Park\n"
      + "Können Sie am Montagmorgen einen Wagen schicken?";
    const c = await conversation([], { text: moving });
    const { asked, drafter } = model(moving);
    const text = `Danke, passtMoritz Vogt · Tue 28 Jul 2026, 10:29\n${moving}`;
    await expect(svc.draftFromText(c.ctx, { text, inReplyToMessageId: c.id }, { drafter })).rejects.toMatchObject({ code: "ai_draft_declined" });
    expect(asked.map(({ question }) => question.own)).toEqual([{ text: "Danke, passt" }, { text: "Danke, passt" }]);
    expect(await c.stored()).toEqual([]);
  });

  it("is asked with what they pasted from the letter, a sentence of it or all of it", async () => {
    const c = await conversation([], { text: "La livraison aura lieu vendredi matin entre neuf et onze heures. Merci !" });
    for (const text of [
      "La livraison aura lieu vendredi matin entre neuf et onze heures.\nProposer plutôt lundi.",
      "La livraison aura lieu vendredi matin entre neuf et onze heures. Merci !\n\nProposer plutôt lundi.",
    ]) {
      const { asked, drafter } = model("Lundi vous conviendrait-il ?");
      await svc.draftFromText(c.ctx, { text, inReplyToMessageId: c.id }, { drafter });
      expect(asked[0]!.question.own).toEqual({ text });
    }
  });

  it("is asked with every word of an app that sends the person's words alone, also a pasted quote", async () => {
    const c = await conversation();
    const { asked, drafter } = model(ANSWER);
    await svc.draftFromText(c.ctx, { text: `Bitte darauf eingehen:\n${quoted}`, inReplyToMessageId: c.id, ownWordsOnly: true }, { drafter });
    expect(asked[0]!.question.own).toEqual({ text: `Bitte darauf eingehen:\n${quoted}` });
  });
});

describe("the letters a draft is grounded in", () => {
  const roles = async (extra: Letter[]) => {
    const c = await conversation(extra);
    const { asked, drafter } = model(ANSWER);
    await svc.draftFromMessage(c.ctx, c.id, { drafter });
    return (asked[0]!.question.context.threadMessages as { from: string; writtenByOwner: boolean }[])
      .map(({ from, writtenByOwner }) => [from, writtenByOwner]);
  };
  const USUAL = [[ME, true], ["k.brandt@verein.example", false]];

  it("a received letter filed in Sent is no example of the person's writing", async () => {
    expect(await roles([
      { from: SENDER, name: "Moritz Vogt", text: "Wann beginnt die Frist?", at: 3, folder: "Sent", to: ["list@verein.example"] },
      { from: "p.keller@verein.example", name: "Petra Keller", text: "Ich bin auch dabei.", at: 4, folder: "Sent" },
    ])).toEqual([["p.keller@verein.example", false], [SENDER, false], ...USUAL]);
  });

  it("a letter written from another of the person's addresses stays one", async () => {
    expect(await roles([{ from: "sabine@home.example", text: "Noch etwas.", at: 3, folder: "Sent", to: [SENDER] }]))
      .toEqual([["sabine@home.example", true], ...USUAL]);
  });

  it("a second copy of the letter on screen is no earlier letter, and brings no older one in for it", async () => {
    const extra: Letter[] = Array.from({ length: 18 }, (_none, i) => ({ from: SENDER, text: `Notiz ${i}`, at: 3 + i / 10 }));
    const c = await conversation([...extra, { from: SENDER, name: "Moritz Vogt", text: THANKS, at: 8, folder: "Sent", header: "thanks@post" }]);
    const { asked, drafter } = model(ANSWER);
    await svc.draftFromMessage(c.ctx, c.id, { drafter });
    expect(asked[0]!.question.context.threadMessages).toHaveLength(19);
    expect(JSON.stringify(asked)).not.toContain("Teilnehmenden");
  });
});

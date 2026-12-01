import { describe, it, expect } from "vitest";
import { createApp, apiRoutes, type ApiDeps } from "@trafficflow/api";
import { localRoutes } from "../src/routes/local.js";
import { makeSonnetDrafter, type DraftInput, type DraftPort } from "@trafficflow/core";
import {
  makeDeps, seedSession, seedThread, seedMessage, seedMailbox, seedBody, req, FIXED_NOW,
} from "./helpers.js";
import { drafts, kbEntries, type AccessVerdict, type EntitlementsPort } from "@trafficflow/db";

const app = createApp(apiRoutes);
const H = (r: Request, d: ApiDeps): Promise<Response> => app.handle(r, { ...d, session: null, idempotency: null });

describe("the reply draft disclosure", () => {
  it.each([false, true])("shares full conversation text only for an explicit opt-in (with typed text: %s)", async (withText) => {
    const requests: string[] = [];
    const drafter = makeSonnetDrafter({ messages: { async create(params) {
      requests.push(JSON.stringify(params));
      return { content: [{ type: "text", text: '{"subject":"Re: Plans","body":"Sounds good."}' }] };
    } } });
    const { db, deps } = await makeDeps(FIXED_NOW, {}, { drafter });
    const session = await seedSession(db, { now: FIXED_NOW });
    const other = await seedSession(db, { now: FIXED_NOW });
    const { accountId } = session;
    const mailboxId = await seedMailbox(db, { accountId });
    const threadId = await seedThread(db, { accountId });
    const anotherThread = await seedThread(db, { accountId });
    const scope = { accountId, mailboxId, threadId };
    const { id: target } = await seedMessage(db, { ...scope, snippet: "Current excerpt", date: FIXED_NOW });
    const { id: prior } = await seedMessage(db, { ...scope, snippet: "Earlier excerpt", date: new Date(FIXED_NOW.getTime() - 1_000) });
    const { id: unrelated } = await seedMessage(db, { ...scope, threadId: anotherThread, snippet: "Different conversation" });
    const { id: foreign } = await seedMessage(db, { accountId: other.accountId, snippet: "Different account" });
    await seedBody(db, { messageId: target, text: "Current excerpt. Complete current text." });
    await seedBody(db, { messageId: prior, text: "Earlier excerpt. Complete earlier text." });
    await seedBody(db, { messageId: unrelated, text: "Different conversation" });
    await seedBody(db, { messageId: foreign, text: "Different account" });
    const typed = "Thursday works. Bring the small model.";
    const path = withText ? "/drafts/from-text" : `/messages/${target}/draft`;
    for (const optIn of [undefined, "true", true]) {
      const body = { ...(withText ? { text: typed, inReplyToMessageId: target } : {}), fullConversation: optIn };
      const response = await H(req("POST", path, {
        bearer: session.token, ...(withText || optIn !== undefined ? { body: JSON.stringify(body) } : {}),
      }), deps);
      expect(response.status).toBe(202);
      const request = requests.at(-1)!;
      expect(request).toContain("Current excerpt");
      expect(request).toContain("Earlier excerpt");
      expect(request).not.toMatch(/Different conversation|Different account/);
      if (withText) expect(request).toContain(typed);
      if (optIn === true) {
        expect(request).toContain("Complete current text");
        expect(request).toContain("Complete earlier text");
      } else {
        expect(request).not.toMatch(/Complete current text|Complete earlier text/);
      }
    }
    expect(requests).toHaveLength(3);
  });
});

/** A capturing mock DraftPort injected via makeDeps `over.drafter` (no network). */
function mockDrafter(): DraftPort & { calls: number; inputs: DraftInput[] } {
  const m = {
    calls: 0,
    inputs: [] as DraftInput[],
    async draft(input: DraftInput) {
      m.calls += 1;
      m.inputs.push(input);
      return { subject: "Re: your message", body: "AI-drafted reply.", rationale: "grounded in KB + thread" };
    },
  };
  return m;
}

describe("POST /messages/:id/draft — AI draft-from-history (Phase 3b)", () => {
  it("streams provisional words, then returns the saved draft and replays its receipt", async () => {
    let finish!: () => void;
    const writing = new Promise<void>((resolve) => { finish = resolve; });
    let calls = 0;
    const drafter: DraftPort = {
      async draft(_input, options) {
        calls++;
        options?.onPreview?.("Hello");
        await writing;
        return { body: "Hello again.", subject: "Re: Hello", rationale: "" };
      },
    };
    const { db, deps } = await makeDeps(FIXED_NOW, {}, { drafter });
    const session = await seedSession(db, { now: FIXED_NOW });
    const mailboxId = await seedMailbox(db, { accountId: session.accountId });
    const { id } = await seedMessage(db, { accountId: session.accountId, mailboxId });
    const buy = () => H(req("POST", `/messages/${id}/draft`, {
      bearer: session.token, headers: { Accept: "application/x-ndjson", "Idempotency-Key": "one-live-draft" },
    }), deps);

    const pending = buy();
    let first: Response;
    let remaining: Promise<ReadableStreamReadResult<Uint8Array>>;
    try {
      first = await pending;
      expect(first.headers.get("content-type")).toBe("application/x-ndjson");
      expect(first.headers.get("x-ohmail-account")).toBe(session.accountId);
      const reader = first.body!.getReader();
      const preview = await reader.read();
      expect(JSON.parse(new TextDecoder().decode(preview.value))).toEqual({ type: "preview", text: "Hello" });
      expect(await db.select({ id: drafts.id }).from(drafts)).toEqual([]);
      remaining = reader.read();
    } finally {
      finish();
    }
    const result = JSON.parse(new TextDecoder().decode((await remaining!).value));

    const replay = await buy();
    expect(replay.status).toBe(202);
    expect(replay.headers.get("x-sync-seq")).toBeTruthy();
    expect(result).toEqual({
      type: "result", status: 202, body: { draftId: expect.any(String) }, syncSeq: replay.headers.get("x-sync-seq"),
    });
    expect(await replay.json()).toEqual(result.body);
    expect(calls).toBe(1);
  });

  it("202 { draftId }, echoes X-Sync-Seq, stores a 'draft' (never sent), visible in /sync creates", async () => {
    const drafter = mockDrafter();
    const { db, deps } = await makeDeps(FIXED_NOW, {}, { drafter });
    const s = await seedSession(db, { now: FIXED_NOW });
    const threadId = await seedThread(db, { accountId: s.accountId, subject: "Refund" });
    const mailboxId = await seedMailbox(db, { accountId: s.accountId });
    // KB entry the retrieval should surface + a prior thread message for context.
    await db.insert(kbEntries).values({
      accountId: s.accountId, title: "Refund policy", content: "We refund purchases within 30 days.",
    });
    // KbService.retrieve is websearch_to_tsquery (AND-semantics): the query
    // (subject+snippet) tokens must all be in the KB doc to match.
    const { id: target } = await seedMessage(db, {
      accountId: s.accountId, mailboxId, threadId, subject: "Refund policy", snippet: "refund within 30 days",
    });
    await seedMessage(db, {
      accountId: s.accountId, mailboxId, threadId, snippet: "PRIOR-THREAD-SNIPPET",
      fromAddress: "me@lichtgrat.example", date: new Date(FIXED_NOW.getTime() - 1000),
    });

    const res = await H(req("POST", `/messages/${target}/draft`, { bearer: s.token }), deps);
    expect(res.status).toBe(202);
    expect(res.headers.get("x-sync-seq")).toBeTruthy();
    const { draftId } = await res.json();
    expect(draftId).toBeTruthy();
    expect(drafter.calls).toBe(1);

    // The drafter received the KB entry + the thread sibling snippet.
    const input = drafter.inputs[0]!;
    expect(input.context.kbEntries.map((e) => e.title)).toContain("Refund policy");
    expect(input.context.threadMessages.map((t) => t.snippet)).toContain("PRIOR-THREAD-SNIPPET");

    // Stored, not sent: GET the draft → status 'draft' with the AI body + linkage.
    const got = await H(req("GET", `/drafts/${draftId}`, { bearer: s.token }), deps);
    expect(got.status).toBe(200);
    const draft = await got.json();
    expect(draft.status).toBe("draft");
    expect(draft.body).toBe("AI-drafted reply.");
    expect(draft.rationale).toBe("grounded in KB + thread");
    expect(draft.inReplyToMessageId).toBe(target);

    // Visible in /sync creates as a `draft` entity (no tombstone).
    const sync = await H(req("GET", "/sync?since=0", { bearer: s.token }), deps);
    const body = await sync.json();
    const create = body.changes.creates.find((c: { id: string }) => c.id === draftId);
    expect(create).toBeDefined();
    expect(create.type).toBe("draft");
    expect(body.changes.deletes.find((d: { id: string }) => d.id === draftId)).toBeUndefined();
  });

  it("replays the same draft receipt and sync sequence without buying another draft", async () => {
    const drafter = mockDrafter();
    const { db, deps } = await makeDeps(FIXED_NOW, {}, { drafter });
    const s = await seedSession(db, { now: FIXED_NOW });
    const mailboxId = await seedMailbox(db, { accountId: s.accountId });
    const { id: target } = await seedMessage(db, { accountId: s.accountId, mailboxId });
    const purchase = () => H(req("POST", `/messages/${target}/draft`, {
      bearer: s.token, headers: { "Idempotency-Key": "one-draft-press" },
    }), deps);

    const first = await purchase();
    expect(first.status).toBe(202);
    const receipt = await first.json();
    expect(receipt).toEqual({ draftId: expect.any(String) });
    const seq = first.headers.get("x-sync-seq");
    expect(seq).toBeTruthy();

    const replay = await purchase();
    expect(replay.status).toBe(202);
    expect(replay.headers.get("x-sync-seq")).toBe(seq);
    expect(await replay.json()).toEqual(receipt);
    expect(drafter.calls).toBe(1);
  });

  it("drafts a target carrying the no_ai flag", async () => {
    const drafter = mockDrafter();
    const { db, deps } = await makeDeps(FIXED_NOW, {}, { drafter });
    const s = await seedSession(db, { now: FIXED_NOW });
    const { id: target } = await seedMessage(db, { accountId: s.accountId, noAi: true });

    const res = await H(req("POST", `/messages/${target}/draft`, { bearer: s.token }), deps);
    expect(res.status).toBe(202);
    expect(drafter.calls).toBe(1);
  });

  it("drafts a target carrying a sensitivity category", async () => {
    const drafter = mockDrafter();
    const { db, deps } = await makeDeps(FIXED_NOW, {}, { drafter });
    const s = await seedSession(db, { now: FIXED_NOW });
    const { id: target } = await seedMessage(db, { accountId: s.accountId, sensitivityCategory: "otp" });

    const res = await H(req("POST", `/messages/${target}/draft`, { bearer: s.token }), deps);
    expect(res.status).toBe(202);
    expect(drafter.calls).toBe(1);
  });

  it("no drafter wired → 503 drafter_unconfigured (retryable:false), not 500 internal", async () => {
    const { db, deps } = await makeDeps();
    const s = await seedSession(db, { now: FIXED_NOW });
    const { id: target } = await seedMessage(db, { accountId: s.accountId });
    // A rules-only deployment: legitimate (a preview, a local run), so the host is NOT broken
    // and must not report itself as such. This used to be `500 internal`, which logged a healthy
    // deployment as failing and gave the client no code to render.
    const noAi: ApiDeps = { ...deps, services: { ...deps.services!, drafter: undefined } };

    const res = await H(req("POST", `/messages/${target}/draft`, { bearer: s.token }), noAi);
    expect(res.status).toBe(503);
    const body = await res.json();
    // The SAME code the workflow enqueue refusal uses — one condition, one code to render.
    expect(body.error.code).toBe("drafter_unconfigured");
    expect(body.error.retryable).toBe(false);
  });

  it("includes the flagged thread sibling as context", async () => {
    const drafter = mockDrafter();
    const { db, deps } = await makeDeps(FIXED_NOW, {}, { drafter });
    const s = await seedSession(db, { now: FIXED_NOW });
    const threadId = await seedThread(db, { accountId: s.accountId });
    const mailboxId = await seedMailbox(db, { accountId: s.accountId });
    const { id: target } = await seedMessage(db, {
      accountId: s.accountId, mailboxId, threadId, subject: "advise", snippet: "target",
      date: new Date(FIXED_NOW.getTime() + 3000),
    });
    await seedMessage(db, {
      accountId: s.accountId, mailboxId, threadId, snippet: "NORMAL-SNIPPET",
      date: new Date(FIXED_NOW.getTime() + 1000),
    });
    await seedMessage(db, {
      accountId: s.accountId, mailboxId, threadId, snippet: "NOKB-SNIPPET", noKb: true,
      date: new Date(FIXED_NOW.getTime() + 2000),
    });

    const res = await H(req("POST", `/messages/${target}/draft`, { bearer: s.token }), deps);
    expect(res.status).toBe(202);
    const snippets = drafter.inputs[0]!.context.threadMessages.map((t) => t.snippet);
    expect(snippets).toContain("NORMAL-SNIPPET");
    expect(snippets).toContain("NOKB-SNIPPET");
  });

  it("cross-account target → 404", async () => {
    const drafter = mockDrafter();
    const { db, deps } = await makeDeps(FIXED_NOW, {}, { drafter });
    const owner = await seedSession(db, { now: FIXED_NOW, token: "ai-owner" });
    const other = await seedSession(db, { now: FIXED_NOW, token: "ai-other" });
    const { id: target } = await seedMessage(db, { accountId: owner.accountId });

    const res = await H(req("POST", `/messages/${target}/draft`, { bearer: other.token }), deps);
    expect(res.status).toBe(404);
    expect(drafter.calls).toBe(0);
  });
});

/**
 * SEC-5 — THE SCREEN OVER THE JOINED PAYLOAD, driven through the route that runs it.
 *
 * The `no_ai`/sensitive refusal above reads ingest FLAGS; this reads the bytes about to be sent.
 * A credential written across a subject and a snippet satisfies every one of those flags, so
 * before the door the drafter was called and a draft carrying it came back.
 */
describe("POST /messages/:id/draft — a credential split across two fields", () => {
  /** Invented, in the shape providers use. Each half is admitted on its own (asserted below). */
  const SPLIT = { subject: "Your passphrase", snippet: "It is 481920, on the label." };

  it("drafts when subject and snippet together resemble authentication mail", async () => {
    const drafter = mockDrafter();
    const { db, deps } = await makeDeps(FIXED_NOW, {}, { drafter });
    const s = await seedSession(db, { now: FIXED_NOW });
    const { id: target } = await seedMessage(db, { accountId: s.accountId, ...SPLIT });

    const res = await H(req("POST", `/messages/${target}/draft`, { bearer: s.token }), deps);
    expect(res.status).toBe(202);
    expect(drafter.calls).toBe(1);
    expect(await db.select().from(drafts)).toHaveLength(1);
  });

  it("also drafts with either field on its own", async () => {
    for (const half of [{ subject: SPLIT.subject }, { snippet: SPLIT.snippet }]) {
      const drafter = mockDrafter();
      const { db, deps } = await makeDeps(FIXED_NOW, {}, { drafter });
      const s = await seedSession(db, { now: FIXED_NOW });
      const { id: target } = await seedMessage(db, { accountId: s.accountId, ...half });

      const res = await H(req("POST", `/messages/${target}/draft`, { bearer: s.token }), deps);
      expect(res.status, JSON.stringify(half)).toBe(202);
      expect(drafter.calls).toBe(1);
    }
  });

  it("drafts with matching knowledge-base grounding about authentication", async () => {
    const drafter = mockDrafter();
    const { db, deps } = await makeDeps(FIXED_NOW, {}, { drafter });
    const s = await seedSession(db, { now: FIXED_NOW });
    const mailboxId = await seedMailbox(db, { accountId: s.accountId });
    const { id: target } = await seedMessage(db, {
      accountId: s.accountId, mailboxId, subject: "Router passphrase", snippet: "label",
    });

    // THE CONTROL FIRST: this target's own join is admitted, so the refusal below is the KB's.
    const before = await H(req("POST", `/messages/${target}/draft`, { bearer: s.token }), deps);
    expect(before.status, "the target alone already refuses — the case proves nothing").toBe(202);

    // The retrieval is websearch_to_tsquery (AND): the query's tokens must all be in the entry.
    await db.insert(kbEntries).values({
      accountId: s.accountId, title: `Router ${SPLIT.subject}`, content: SPLIT.snippet,
    });
    const res = await H(req("POST", `/messages/${target}/draft`, { bearer: s.token }), deps);
    expect(res.status).toBe(202);
    expect(drafter.calls).toBe(2);
  });
});

describe("POST /drafts/from-text — a draft from the person's own words", () => {
  const post = (body: unknown, token: string): Request => req("POST", "/drafts/from-text", { bearer: token, body: JSON.stringify(body) });

  it("keeps only the working letter in Drafts if the composer reloads before the proposal returns", async () => {
    const drafter = mockDrafter();
    const { db, deps } = await makeDeps(FIXED_NOW, {}, { drafter });
    const s = await seedSession(db, { now: FIXED_NOW });
    const mailboxId = await seedMailbox(db, { accountId: s.accountId });
    const original = { mailboxId, subject: "Plans", body: "Bring the plans." };
    const created = await H(req("POST", "/drafts", { bearer: s.token, body: JSON.stringify(original) }), deps);
    expect(created.status).toBe(201);
    const working = await created.json();
    const buy = () => H(req("POST", "/drafts/from-text", {
      bearer: s.token,
      headers: { "Idempotency-Key": "working-letter-proposal" },
      body: JSON.stringify({ text: original.body, mailboxId, subject: original.subject, proposalOnly: true }),
    }), deps);
    // A reloaded composer can abandon the answer without adopting the proposal.
    const response = await buy();
    expect(response.status).toBe(202);
    const sync = await H(req("GET", "/sync?since=0", { bearer: s.token }), deps);
    const { changes } = await sync.json();
    expect(changes.creates.filter((row: { type: string }) => row.type === "draft").map((row: { id: string }) => row.id))
      .toEqual([working.id]);
    const draft = await H(req("GET", `/drafts/${working.id}`, { bearer: s.token }), deps);
    expect(await draft.json()).toMatchObject(original);
    const proposal = await response.json();
    expect(proposal).toEqual({ proposal: {
      mailboxId, subject: "Plans", body: "AI-drafted reply.", html: "<p>AI-drafted reply.</p>", rationale: "grounded in KB + thread",
    } });
    expect(await (await buy()).json()).toEqual(proposal);
    expect(drafter.calls).toBe(1);
  });

  it.each(["Bring the plans.", "AI-drafted reply."])("leaves no unsent copy after sending the selected version (%s)", async (body) => {
    const delivered: string[] = [];
    const { db, deps } = await makeDeps(FIXED_NOW, {}, {
      drafter: mockDrafter(),
      sendAdapter: async () => ({
        async send(message) {
          delivered.push(message.text);
          return { providerMessageId: message.messageId! };
        },
        async messageInSent() { return false; },
        async close() {},
      }),
    });
    const s = await seedSession(db, { now: FIXED_NOW });
    const mailboxId = await seedMailbox(db, { accountId: s.accountId });
    const created = await H(req("POST", "/drafts", { bearer: s.token, body: JSON.stringify({
      mailboxId, subject: "Plans", body: "Bring the plans.", to: [{ name: null, address: "reader@example.invalid" }],
    }) }), deps);
    expect(created.status).toBe(201);
    const working = await created.json();
    const purchase = await H(post({ text: "Bring the plans.", mailboxId, subject: "Plans", proposalOnly: true }, s.token), deps);
    expect(purchase.status).toBe(202);
    const selected = await H(req("PUT", `/drafts/${working.id}`, { bearer: s.token, body: JSON.stringify({ body }) }), deps);
    expect(selected.status).toBe(200);
    const sent = await H(req("POST", `/drafts/${working.id}/send`, {
      bearer: s.token, headers: { "Idempotency-Key": "send-working-letter" },
    }), deps);
    expect(sent.status).toBe(200);
    expect(delivered).toEqual([body]);
    expect(await db.select({ status: drafts.status }).from(drafts)).toEqual([{ status: "sent" }]);
  });

  it.each(["Bring the plans.", "AI-drafted reply."])("keeps a single reply draft when sending the selected version (%s)", async (body) => {
    const delivered: string[] = [];
    const { db, deps } = await makeDeps(FIXED_NOW, {}, {
      drafter: mockDrafter(),
      sendAdapter: async () => ({
        async send(message) {
          delivered.push(message.text);
          return { providerMessageId: message.messageId! };
        },
        async messageInSent() { return false; },
        async close() {},
      }),
    });
    const s = await seedSession(db, { now: FIXED_NOW });
    const mailboxId = await seedMailbox(db, { accountId: s.accountId });
    const { id: parent } = await seedMessage(db, { accountId: s.accountId, mailboxId });
    const created = await H(req("POST", "/drafts", { bearer: s.token, body: JSON.stringify({
      mailboxId, inReplyToMessageId: parent, subject: "Plans", body: "Bring the plans.", to: [{ name: null, address: "reader@example.invalid" }],
    }) }), deps);
    expect(created.status).toBe(201);
    const working = await created.json();
    const purchase = await H(post({ text: "Bring the plans.", inReplyToMessageId: parent, proposalOnly: true }, s.token), deps);
    expect(purchase.status).toBe(202);
    expect(await purchase.json()).toHaveProperty("proposal");
    const replyAlternate = body === "Bring the plans."
      ? { shown: "yours", text: "AI-drafted reply.", html: "" }
      : { shown: "draft", text: "Bring the plans.", html: "" };
    const selected = await H(req("PUT", `/drafts/${working.id}`, {
      bearer: s.token, body: JSON.stringify({ body, replyAlternate }),
    }), deps);
    expect(selected.status).toBe(200);
    const saved = await H(req("GET", `/drafts/${working.id}`, { bearer: s.token }), deps);
    expect(await saved.json()).toMatchObject({ body, replyAlternate });
    const sent = await H(req("POST", `/drafts/${working.id}/send`, {
      bearer: s.token, headers: { "Idempotency-Key": "send-working-letter" },
    }), deps);
    expect(sent.status).toBe(200);
    expect(delivered).toEqual([body]);
    expect(await db.select({ status: drafts.status, alternate: drafts.replyAlternate }).from(drafts))
      .toEqual([{ status: "sent", alternate: null }]);
  });

  it("returns a reply based on message context without putting a draft in the mailbox", async () => {
    const drafter = mockDrafter();
    const { db, deps } = await makeDeps(FIXED_NOW, {}, { drafter });
    const s = await seedSession(db, { now: FIXED_NOW });
    const mailboxId = await seedMailbox(db, { accountId: s.accountId });
    const { id: parent } = await seedMessage(db, { accountId: s.accountId, mailboxId });
    const buy = () => H(req("POST", `/messages/${parent}/draft`, {
      bearer: s.token,
      headers: { "Idempotency-Key": "context-reply-proposal" },
      body: JSON.stringify({ proposalOnly: true }),
    }), deps);
    const response = await buy();
    expect(response.status).toBe(202);
    const proposal = await response.json();
    expect(proposal).toMatchObject({ proposal: { mailboxId, body: "AI-drafted reply." } });
    expect(await (await buy()).json()).toEqual(proposal);
    expect(drafter.calls).toBe(1);
    expect(await db.select({ id: drafts.id }).from(drafts)).toEqual([]);
  });

  it("202 { draftId } with X-Sync-Seq: the words reach the drafter, the draft is stored in the mailbox named, never sent", async () => {
    const drafter = mockDrafter();
    const { db, deps } = await makeDeps(FIXED_NOW, {}, { drafter });
    const s = await seedSession(db, { now: FIXED_NOW });
    const mailboxId = await seedMailbox(db, { accountId: s.accountId });
    const res = await H(post({ text: "ask Ines for the signed contract", mailboxId, subject: "Contract" }, s.token), deps);
    expect(res.status).toBe(202);
    expect(res.headers.get("x-sync-seq")).toBeTruthy();
    const { draftId } = await res.json();
    expect(drafter.inputs[0]!.own).toEqual({ text: "ask Ines for the signed contract", replying: false, subject: "Contract" });
    const got = await (await H(req("GET", `/drafts/${draftId}`, { bearer: s.token }), deps)).json();
    expect([got.status, got.mailboxId, got.subject, got.inReplyToMessageId]).toEqual(["draft", mailboxId, "Contract", null]);
  });

  it("metered: no Idempotency-Key is a 400 before anything is read or asked", async () => {
    const drafter = mockDrafter();
    const { db, deps } = await makeDeps(FIXED_NOW, {}, { drafter });
    const s = await seedSession(db, { now: FIXED_NOW });
    // A metered composition whose every answer is open: what is refused is the missing key alone.
    const access = async (): Promise<AccessVerdict> => ({ ok: true, limits: { mailboxes: 5, storageBytes: 1_000, canAddMailbox: true, aiEnabled: true } });
    const port: EntitlementsPort = {
      access, accessOrFault: access,
      spend: async (_a, _b, key) => ({ verdict: "ok", charged: true, attempt: key }),
      release: async () => "settled" as const, manageLink: async () => null, releaseAccount: async () => "none",
    };
    const metered: ApiDeps = { ...deps, services: { ...deps.services!, entitlementsPort: port } };
    const res = await H(post({ text: "hello" }, s.token), metered);
    expect([res.status, (await res.json()).error.code]).toEqual([400, "idempotency_key_required"]);
    expect(drafter.calls).toBe(0);
  });

  it("no drafter wired is a 503 drafter_unconfigured; an unverified account is refused before it", async () => {
    const { db, deps } = await makeDeps();
    const s = await seedSession(db, { now: FIXED_NOW });
    const mailboxId = await seedMailbox(db, { accountId: s.accountId });
    const noAi: ApiDeps = { ...deps, services: { ...deps.services!, drafter: undefined } };
    const res = await H(post({ text: "hello", mailboxId }, s.token), noAi);
    expect([res.status, (await res.json()).error.code]).toEqual([503, "drafter_unconfigured"]);
    const u = await seedSession(db, { now: FIXED_NOW, lastTwofaAt: FIXED_NOW, emailVerified: false });
    const refused = await H(post({ text: "hello", mailboxId }, u.token), deps);
    expect([refused.status, (await refused.json()).error.code]).toEqual([403, "email_unverified"]);
  });

  it("the desktop's own table serves it too, unmetered, on the desktop's own drafter", async () => {
    const drafter = mockDrafter();
    const { db, deps } = await makeDeps(FIXED_NOW, {}, { drafter });
    const s = await seedSession(db, { now: FIXED_NOW });
    const mailboxId = await seedMailbox(db, { accountId: s.accountId });
    const local = createApp(localRoutes);
    const res = await local.handle(post({ text: "hello", mailboxId }, s.token), { ...deps, session: null, idempotency: null });
    expect(res.status).toBe(202);
    expect(drafter.calls).toBe(1);
  });
});

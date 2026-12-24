import { randomUUID } from "node:crypto";
import type { EngineMessage, EngineMutation } from "@ohmail/wire";
import { IDBFactory } from "fake-indexeddb";
import { describe, expect, it } from "vitest";
import { drafts, flagState, folderState, mailboxes, messageStates, messages, messageTags, outboundSends, rules, tags } from "@trafficflow/db";
import { apiRoutes, createApp, type ApiDeps } from "@trafficflow/api";
import { HttpAdapter, IndexedDbMirrorStore, OhmailEngine, type FetchLike } from "@ohmail/client-engine";
import { FIXED_NOW, makeDeps, seedBody, seedMailbox, seedMessage, seedSession } from "../packages/api/test/helpers.js";

/**
 * EVERY ACT ONCE, WHATEVER THE LINE DOES. A person writes, sends, schedules, files and decides through
 * the client engine and the real routes over one database. Each round loses something at every write:
 * the request, the answer, the answer twice, the app after the answer. When the line is well again the
 * account must hold exactly what it holds after a round where nothing was lost: one rule for every act,
 * and a new act needs one line here. `test/cuts` is the long variant, with real mail and calendar servers.
 */
const app = createApp(apiRoutes);

type Loss = "request" | "answer" | "refused";
interface Cut { name: string; losses: Loss[]; ends?: true }
const CUTS: Cut[] = [
  { name: "the request never arrives", losses: ["request"] },
  { name: "the answer is lost", losses: ["answer"] },
  { name: "the answer is lost twice", losses: ["answer", "answer"] },
  { name: "the answer is lost and the app ends", losses: ["answer"], ends: true },
  { name: "the request is lost, the app ends, then the answer is lost", losses: ["request", "answer"], ends: true },
  { name: "the server fails once, then the answer is lost", losses: ["refused", "answer"] },
];

const LETTERS = ["read it", "read, then unread", "move it", "move it away and back", "answer later", "tag it", "delete it", "let them in", "screen them out", "rule"] as const;

async function round(cut: Cut | null) {
  const delivered: string[] = [];
  const { db, deps, clock } = await makeDeps(FIXED_NOW, {}, {
    sendAdapter: (async () => ({
      async send(m: { subject: string; text?: string; messageId?: string }) { delivered.push(`${m.subject}: ${(m.text ?? "").split("\n")[0]}`); return { providerMessageId: m.messageId ?? "" }; },
      async messageInSent() { return false; },
      async close() { /* nothing is open */ },
    })) as never,
  });
  const s = await seedSession(db, { now: FIXED_NOW });
  const mailboxId = await seedMailbox(db, { accountId: s.accountId, folders: ["INBOX", "Trash", "ohmail/Screener", "ohmail/News", "ohmail/Receipts", "ohmail/Screened"].map((folder) => ({ folder })) });
  await db.update(mailboxes).set({ trashFolder: "Trash" });
  for (const [i, subject] of LETTERS.entries()) {
    const held = subject === "let them in" || subject === "screen them out";
    const m = await seedMessage(db, {
      accountId: s.accountId, mailboxId, subject, fromAddress: `sender-${i}@people.example`, folder: held ? "ohmail/Screener" : "INBOX", date: FIXED_NOW, arrivedAt: FIXED_NOW,
      nativeLocator: { folder: held ? "ohmail/Screener" : "INBOX", ref: `1:${i + 1}` },
    });
    await seedBody(db, { messageId: m.id, text: `The words of ${subject}.` });
  }

  const met = new Map<string, number>();
  const lost: string[] = [];
  const fetchImpl: FetchLike = async (url, init) => {
    const headers = new Headers(init?.headers as HeadersInit | undefined);
    headers.set("authorization", `Bearer ${s.token}`);
    const method = init?.method ?? "GET";
    const ask = `${method} ${new URL(url).pathname}`;
    const which = `${ask} ${headers.get("idempotency-key") ?? ""}`;
    const n = met.get(which) ?? 0;
    const loss = method === "GET" ? undefined : cut?.losses[n];
    if (method !== "GET") met.set(which, n + 1);
    if (loss !== undefined) lost.push(`${loss} of ${ask}`);
    if (loss === "request") throw new TypeError("fetch failed");
    if (loss === "refused") return new Response(JSON.stringify({ error: { code: "internal", message: "internal error" } }), { status: 500, headers: { "content-type": "application/json" } });
    const res = await app.handle(new Request(url, { ...init, headers }), { ...(deps as ApiDeps), session: null, idempotency: null });
    if (loss === "answer") throw new TypeError("fetch failed");
    return res;
  };

  const factory = new IDBFactory();
  const now = (): Date => clock.now();
  const open = async (): Promise<{ engine: OhmailEngine; store: IndexedDbMirrorStore }> => {
    const store = new IndexedDbMirrorStore({ owner: "acct-every-act", factory });
    const engine = new OhmailEngine({ adapter: new HttpAdapter({ baseUrl: "http://localhost", fetch: fetchImpl }), store, now, outboxAutoReplay: false });
    await engine.start();
    await engine.syncOnce();
    return { engine, store };
  };
  let { engine, store } = await open();
  const waits: string[] = [];
  /** The line well again: what waits is sent, by an app that was closed meanwhile where the cut says so. */
  const settle = async (): Promise<void> => {
    if (cut?.ends) { engine.dispose(); store.close(); ({ engine, store } = await open()); }
    for (let i = 0; i < 14 && engine.pendingMutations().length > 0; i++) { clock.advance(20_000); await engine.flushPending(); }
    waits.push(...engine.pendingMutations().map((p) => `${p.mutation.kind} still waits`), ...engine.abandoned().map((p) => `${p.mutation.kind} was given up: ${p.error?.code ?? ""}`));
    await engine.syncOnce();
  };
  const press = async (m: EngineMutation, sameTime = false): Promise<void> => { await engine.mutate(m, { key: randomUUID() }); if (!sameTime) await settle(); };
  const letter = (subject: string): string => {
    const m = engine.read().entries<EngineMessage>("message").map((e) => e.entity).find((x) => x.subject === subject);
    if (m === undefined) throw new Error(`the app does not hold "${subject}"`);
    return m.id;
  };
  const draftOf = async (subject: string): Promise<string> => (await db.select({ id: drafts.id, subject: drafts.subject }).from(drafts)).find((d) => d.subject === subject)!.id;
  const to = [{ name: null, address: "mia@people.example" }];
  const save = (subject: string, body: string, draftId: string | null = null): EngineMutation => ({ kind: "draft_save", draftId, mailboxId, subject, body, to, cc: [], bcc: [] });

  await press({ kind: "mark_seen", messageIds: [letter("read it")], unread: false });
  await press({ kind: "mark_seen", messageIds: [letter("read, then unread")], unread: false }, true);
  await press({ kind: "mark_seen", messageIds: [letter("read, then unread")], unread: true });
  await press({ kind: "move", messageId: letter("move it"), folder: "ohmail/News" });
  await press({ kind: "move", messageId: letter("move it away and back"), folder: "ohmail/Receipts" }, true);
  await press({ kind: "move", messageId: letter("move it away and back"), folder: "INBOX" });
  await press({ kind: "triage_set", messageId: letter("answer later"), state: "reply_later" });
  await press({ kind: "tag_assign", messageId: letter("tag it"), tagId: randomUUID(), assigned: true, createName: "Garden" });
  await press({ kind: "message_delete", messageId: letter("delete it") });
  await press({ kind: "screener_decide", senderId: letter("let them in"), decision: "yes", dest: "reads", scope: "sender", applyRetro: true });
  await press({ kind: "screener_decide", senderId: letter("screen them out"), decision: "no", scope: "sender", applyRetro: true });
  await press({ kind: "rule_create", ruleKind: "sender", match: "sender-9@people.example", destination: "ohmail/Receipts", priority: 10, applyRetro: true });
  await press(save("a draft", "The first words."));
  await press(save("a draft", "The last words.", await draftOf("a draft")));
  await press(save("a draft thrown away", "Words."));
  await press({ kind: "draft_discard", draftId: await draftOf("a draft thrown away") });
  await press({ kind: "mail_send", inReplyTo: null, mailboxId, subject: "a letter", body: "Hello.", to });
  await press({ kind: "mail_send", inReplyTo: letter("read it"), body: "An answer.", attachments: [{ filename: "note.txt", contentType: "text/plain", contentBase64: Buffer.from("a file").toString("base64") }] } as EngineMutation);
  await press(save("a saved letter", "The first words."));
  await press({ kind: "mail_send", inReplyTo: null, mailboxId, subject: "a saved letter", body: "The last words.", to, draftId: await draftOf("a saved letter") });
  const answer = (body: string, over: object): EngineMutation => ({ subject: "Re: move it", body, to, cc: [], bcc: [], ...over }) as unknown as EngineMutation;
  await press(answer("The first words.", { kind: "draft_save", draftId: null, mailboxId, inReplyToMessageId: letter("move it"), threadId: null }));
  await press(answer("The last words.", { kind: "mail_send", inReplyTo: letter("move it"), draftId: await draftOf("Re: move it") }));
  const later = new Date(FIXED_NOW.getTime() + 6 * 3_600_000).toISOString();
  await press({ kind: "mail_send", inReplyTo: null, mailboxId, subject: "a letter for later", body: "Later.", to, sendAt: later });
  await press({ kind: "mail_send", inReplyTo: null, mailboxId, subject: "a letter not for later", body: "Later.", to, sendAt: later });
  await press({ kind: "draft_schedule_cancel", draftId: await draftOf("a letter not for later") });

  const [held, folders, flags, states, names, on] = [
    await db.select().from(messages), await db.select().from(folderState), await db.select().from(flagState),
    await db.select().from(messageStates), await db.select().from(tags), await db.select().from(messageTags),
  ];
  const account = {
    letters: held.map((m) => {
      const seen = flags.find((f) => f.messageId === m.id)?.desiredSeen ?? !m.unread;
      return `${m.subject}: ${folders.find((f) => f.messageId === m.id)?.desiredFolder}, ${seen ? "read" : "unread"}, ${states.find((x) => x.messageId === m.id)?.state ?? "none"}`;
    }).sort(),
    tagged: on.map((x) => `${held.find((m) => m.id === x.messageId)?.subject}: ${names.find((t) => t.id === x.tagId)?.name}`).sort(),
    tags: names.map((t) => t.name).sort(),
    rules: (await db.select({ match: rules.match, destination: rules.destination }).from(rules)).map((r) => `${r.match}: ${r.destination}`).sort(),
    drafts: (await db.select({ subject: drafts.subject, body: drafts.body, status: drafts.status }).from(drafts)).map((d) => `${d.subject}: ${d.status}, ${d.body}`).sort(),
    sends: (await db.select({ status: outboundSends.status }).from(outboundSends)).map((x) => x.status).sort(),
    delivered: [...delivered].sort(),
    waits,
  };
  /** What the app shows, by the same words. Its own stand-in for a sent letter goes when the mail server's copy comes. */
  const shown = engine.read().entries<EngineMessage>("message").filter(({ entity: m }) => m.folder !== "Sent").map(({ entity: m }) => `${m.subject}: ${m.folder}, ${m.unread ? "unread" : "read"}, ${m.triage?.state ?? "none"}`).sort();
  engine.dispose(); store.close();
  return { account, shown, lost };
}

describe("every act once, whatever the line does", () => {
  const whole = round(null);

  it("nothing lost: the account holds what was asked for", async () => {
    const { account, shown } = await whole;
    expect(account.waits).toEqual([]);
    expect(account.delivered).toEqual(["Re: move it: The last words.", "Re: read it: An answer.", "a letter: Hello.", "a saved letter: The last words."]);
    expect(account.tagged).toEqual(["tag it: Garden"]);
    expect(account.drafts).toMatchInlineSnapshot(`
      [
        "Re: move it: sent, The last words.",
        "Re: read it: sent, An answer.",
        "a draft: draft, The last words.",
        "a letter for later: scheduled, Later.",
        "a letter not for later: draft, Later.",
        "a letter: sent, Hello.",
        "a saved letter: sent, The last words.",
      ]
    `);
    expect(account.letters).toMatchInlineSnapshot(`
      [
        "answer later: INBOX, unread, reply_later",
        "delete it: Trash, unread, none",
        "let them in: ohmail/News, unread, none",
        "move it away and back: INBOX, unread, none",
        "move it: ohmail/News, unread, none",
        "read it: INBOX, read, none",
        "read, then unread: INBOX, unread, none",
        "rule: INBOX, unread, none",
        "screen them out: ohmail/Screened, unread, none",
        "tag it: INBOX, unread, none",
      ]
    `);
    expect(shown, "the app agrees with the account; what is in Trash is not in a list").toEqual(account.letters.filter((l) => !l.includes(": Trash,")));
  }, 60_000);

  it.each(CUTS.map((c) => [c.name, c] as const))("%s: the account and the app hold the same as without it", async (_name, cut) => {
    const [cutShort, uncut] = await Promise.all([round(cut), whole]);
    expect(cutShort.lost.length, "nothing was lost, so nothing was tested").toBeGreaterThan(20);
    expect(cutShort.account).toEqual(uncut.account);
    expect(cutShort.shown).toEqual(uncut.shown);
  }, 60_000);
});

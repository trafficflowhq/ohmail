import { describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";
import { folderState, mailboxes, messages } from "@trafficflow/db";
import { eq } from "drizzle-orm";
import { dialect } from "@trafficflow/db/dialect";
import { conversationKey, searchConversationKey } from "@trafficflow/core/conversation-fold";
import { isHeldFolder } from "@trafficflow/core/destinations";
import { reindexMessageSearch, searchIndexBackfillPass } from "@trafficflow/core/mail";
import { SearchService, ServiceError, conversationKeySql, searchConversationKeySql, type SearchSort } from "../src/index.js";
import { makeCtx } from "./helpers.js";
import {
  ME, BASE_AT, WORD, keyOf, membersOf, newThread, seedLetter, seedScreenshotCase, type Letter, type Seeded,
} from "./_search-conversations-fixture.js";

/**
 * SEARCH DRAWS A CONVERSATION ONCE. A thread of twelve letters that all carry the words was twelve rows, each its
 * own letter of the one conversation; every other list draws it once. Asked with `group: "conversation"` the
 * answer is one row per conversation in every order, paged without a repeat, counted in conversations, and the row
 * is the matching letter that stands for it: relevance's best match, a date order's first match in that order, and
 * only a letter the filters keep. Asked without it, the answer is the one an older client always had.
 *
 * Runs on PGlite (the server's dialect, the desktop's own store) and in the sqlite project (the phone's store).
 */
const svc = new SearchService();
const SORTS: readonly SearchSort[] = ["relevance", "date_desc", "date_asc", "sender", "mailbox"];

async function world(): Promise<{ ctx: Awaited<ReturnType<typeof makeCtx>>["ctx"]; s: Seeded; db: Awaited<ReturnType<typeof makeCtx>>["db"]; accountId: string; mailboxId: string }> {
  const { db, ctx, accountId, mailboxId } = await makeCtx(new Date(BASE_AT + 40 * 3_600_000));
  const s = await seedScreenshotCase(db, accountId, mailboxId);
  return { ctx, s, db, accountId, mailboxId };
}

const byId = (s: Seeded, id: string): Letter => s.letters.find((l) => l.id === id)!;
const newest = (ls: readonly Letter[]): Letter => [...ls].sort((a, b) => b.at - a.at)[0]!;
const oldest = (ls: readonly Letter[]): Letter => [...ls].sort((a, b) => a.at - b.at)[0]!;

describe("search groups by conversation when asked", () => {
  it("an older client's question is answered per letter, as before", async () => {
    const { ctx, s } = await world();
    const r = await svc.search(ctx, { q: WORD, sort: "date_desc" });
    const matching = s.letters.filter((l) => l.matches);
    expect(r.items).toHaveLength(matching.length);
    expect(r.total).toBe(matching.length);
    expect(r).not.toHaveProperty("grouped");
    expect(r).not.toHaveProperty("conversations");
    expect(r.items.some((m) => "conversation" in m)).toBe(false);
  });

  it("the screenshot's case: one row per conversation in every order, with its counts", async () => {
    const { ctx, s } = await world();
    for (const sort of SORTS) {
      const r = await svc.search(ctx, { q: WORD, sort, group: "conversation" });
      const keys = r.items.map((m) => conversationKey(m));
      expect(new Set(keys).size, `${sort}: every row its own conversation`).toBe(keys.length);
      expect(keys.sort(), sort).toEqual(["A", "B", "C", "R", "Q"].map((c) => keyOf(s, s.letters.find((l) => l.conv === c)!)).sort());
      expect(r.grouped).toBe("conversation");
      expect(r.conversations, sort).toBe(5);
      expect(r.total, `${sort}: total keeps counting letters`).toBe(s.letters.filter((l) => l.matches).length);
      for (const m of r.items) {
        const l = byId(s, m.id);
        expect(l.matches, `${sort}: the row is a letter that matched`).toBe(true);
        expect(m.conversation?.key).toBe(conversationKey(m));
      }
    }
    const rel = await svc.search(ctx, { q: WORD, group: "conversation" });
    const a = rel.items.find((m) => byId(s, m.id).conv === "A")!;
    expect(a.conversation?.matched, "every member the fused set holds").toBe(12);
  });

  it("a date order is led by each conversation's first match in that order", async () => {
    const { ctx, s } = await world();
    const desc = await svc.search(ctx, { q: WORD, sort: "date_desc", group: "conversation" });
    const firstOf = (conv: Letter["conv"], pick: (ls: Letter[]) => Letter) => pick(membersOf(s, conv)).id;
    expect(desc.items.map((m) => m.id)).toEqual([
      firstOf("B", newest), firstOf("A", newest), firstOf("R", newest), firstOf("C", newest), firstOf("Q", newest),
    ]);
    const asc = await svc.search(ctx, { q: WORD, sort: "date_asc", group: "conversation" });
    expect(asc.items.map((m) => m.id)).toEqual([
      firstOf("A", oldest), firstOf("Q", oldest), firstOf("B", oldest), firstOf("C", oldest), firstOf("R", oldest),
    ]);
  });

  it("pages never repeat a conversation and every order walks all of them, the same way twice", async () => {
    const { ctx, s } = await world();
    for (const sort of SORTS) {
      const walk = async (): Promise<string[]> => {
        const ids: string[] = [];
        let cursor: string | undefined;
        for (let guard = 0; guard < 20; guard++) {
          const r = await svc.search(ctx, { q: WORD, sort, limit: 2, parts: "page", group: "conversation", ...(cursor ? { cursor } : {}) });
          ids.push(...r.items.map((m) => m.id));
          if (r.nextCursor === null) break;
          cursor = r.nextCursor;
        }
        return ids;
      };
      const first = await walk();
      const keys = first.map((id) => keyOf(s, byId(s, id)));
      expect(new Set(keys).size, `${sort}: no conversation twice`).toBe(keys.length);
      if (sort !== "relevance") expect(keys, `${sort}: all five`).toHaveLength(5);
      expect(await walk(), `${sort}: stable`).toEqual(first);
      if (sort === "date_desc") {
        const whole = await svc.search(ctx, { q: WORD, sort, group: "conversation" });
        expect(first).toEqual(whole.items.map((m) => m.id));
      }
    }
  });

  it("the filters choose the member: Unread stands for a conversation by its unread letters, a Place by its own", async () => {
    const { ctx, s } = await world();
    const unread = await svc.search(ctx, { q: WORD, sort: "date_desc", group: "conversation", filters: { unread: true } });
    expect(unread.items.map((m) => m.id)).toEqual([
      newest(membersOf(s, "R", (l) => l.unread)).id,
      newest(membersOf(s, "B", (l) => l.unread)).id,
      newest(membersOf(s, "A", (l) => l.unread)).id,
    ]);
    expect(unread.items.every((m) => m.unread)).toBe(true);
    expect(unread.conversations).toBe(3);
    const sent = await svc.search(ctx, { q: WORD, sort: "date_asc", group: "conversation", filters: { folder: "Sent Items" } });
    expect(sent.items.map((m) => m.id)).toEqual([
      oldest(membersOf(s, "A", (l) => l.folder === "Sent Items")).id,
      oldest(membersOf(s, "C", (l) => l.folder === "Sent Items")).id,
    ]);
    const rel = await svc.search(ctx, { q: WORD, group: "conversation", filters: { sender: ME } });
    expect(rel.items.map((m) => byId(s, m.id).conv).sort()).toEqual(["A", "C"]);
    expect(rel.items.every((m) => m.from.address === ME)).toBe(true);
  });

  it("counts and facets are in conversations: the summary, the estimate and the page", async () => {
    const { ctx } = await world();
    const sum = await svc.search(ctx, { q: WORD, parts: "summary", group: "conversation" });
    expect(sum.conversations).toBe(5);
    expect(sum.totalExact).toBe(true);
    expect(sum.facets?.folder).toEqual({ INBOX: 5, "Sent Items": 2 });
    expect(Object.fromEntries(sum.facets!.sender.map((x) => [x.address, x.count]))).toEqual({
      "nora@fernquell.example": 2, [ME]: 2, "ops@waldkraut.example": 1, "shop@waldkraut.example": 1, "info@fernquell.example": 1,
    });
    expect(sum.facets?.unread).toEqual({ true: 3, false: 4 });
    const est = await svc.search(ctx, { q: WORD, parts: "estimate", group: "conversation" });
    expect(est.conversations).toBe(5);
    expect(est.facets?.folder).toEqual({ INBOX: 5, "Sent Items": 2 });
    const page = await svc.search(ctx, { q: WORD, parts: "page", group: "conversation" });
    expect(page.conversations).toBe(5);
    const both = await svc.search(ctx, { q: WORD, sort: "date_desc", group: "conversation" });
    expect(both.conversations).toBe(5);
    expect(both.facets.folder).toEqual({ INBOX: 5, "Sent Items": 2 });
  });

  it("a search with no words lists each conversation once, at its newest letter the filters keep", async () => {
    const { ctx, s } = await world();
    const r = await svc.search(ctx, { q: "", filters: { folder: "INBOX" }, group: "conversation" });
    const keys = r.items.map((m) => conversationKey(m));
    expect(new Set(keys).size).toBe(keys.length);
    const inbox = s.letters.filter((l) => l.folder === "INBOX");
    expect(keys).toHaveLength(new Set(inbox.map((l) => keyOf(s, l))).size);
    const a = r.items.find((m) => byId(s, m.id).conv === "A")!;
    expect(a.id, "the conversation's newest letter in the Inbox").toBe(newest(s.letters.filter((l) => l.conv === "A" && l.folder === "INBOX")).id);
    expect(r.conversations).toBe(keys.length);
  });

  it("a conversation's cursor is refused by a question for letters; a letter's cursor walks on in a grouped one", async () => {
    const { ctx, s } = await world();
    for (const sort of ["date_desc", "relevance"] as const) {
      const grouped = await svc.search(ctx, { q: WORD, sort, limit: 1, parts: "page", group: "conversation" });
      const plain = await svc.search(ctx, { q: WORD, sort, limit: 1, parts: "page" });
      expect(grouped.nextCursor).not.toBeNull();
      expect(plain.nextCursor).not.toBeNull();
      await expect(svc.search(ctx, { q: WORD, sort, limit: 1, parts: "page", cursor: grouped.nextCursor! })).rejects.toBeInstanceOf(ServiceError);
      // A client that walked into a newer server mid-walk: read on from that letter, grouped.
      const on = await svc.search(ctx, { q: WORD, sort, parts: "page", group: "conversation", cursor: plain.nextCursor! });
      expect(on.grouped).toBe("conversation");
      const keys = on.items.map((m) => conversationKey(m));
      expect(new Set(keys).size).toBe(keys.length);
      expect(on.items.every((m) => byId(s, m.id).matches)).toBe(true);
    }
  });

  it("a letter held at the gate that another sender's headers threaded in neither stands for the conversation nor hides behind it", async () => {
    const { db, ctx, accountId, mailboxId, s } = await world();
    const held = await seedLetter(db, accountId, mailboxId, {
      subject: "Re: R&R: Mails und Fernquell", from: "stranger@elsewhere.example", at: BASE_AT + 30 * 3_600_000,
      folder: "ohmail/Screener", unread: true, threadId: s.threadOf.A,
    });
    // As ingest writes a letter's document with the letter: the account's backfill is done already.
    await reindexMessageSearch(db as never, accountId, held);
    for (const sort of ["date_desc", "relevance"] as const) {
      const r = await svc.search(ctx, { q: WORD, sort, group: "conversation" });
      const ids = r.items.map((m) => m.id);
      expect(ids, sort).toContain(held);
      const a = r.items.filter((m) => m.threadId === s.threadOf.A);
      expect(a.map((m) => m.id).filter((id) => id !== held), `${sort}: the placed conversation still stands, by its own letter`).toHaveLength(1);
      expect(r.items.find((m) => m.id === held)?.conversation?.key).toBe(`msg:${held}`);
      expect(r.conversations).toBe(6);
    }
  });

  it("a row whose letter no longer passes the filter is stood for by the next member on the next read", async () => {
    const { db, ctx, s } = await world();
    const first = await svc.search(ctx, { q: WORD, sort: "date_desc", group: "conversation", filters: { unread: true } });
    const rowA = first.items.find((m) => byId(s, m.id).conv === "A")!;
    const unreadA = membersOf(s, "A", (l) => l.unread).sort((x, y) => y.at - x.at);
    expect(rowA.id).toBe(unreadA[0]!.id);
    // Opened and so read: the next answer stands for the conversation by its next unread letter.
    await db.update(messages).set({ unread: false }).where(eq(messages.id, rowA.id));
    const next = await svc.search(ctx, { q: WORD, sort: "date_desc", group: "conversation", filters: { unread: true } });
    expect(next.items.find((m) => byId(s, m.id).conv === "A")?.id).toBe(unreadA[1]!.id);
    // Moved out of the Place asked: the same.
    const sent = await svc.search(ctx, { q: WORD, sort: "date_desc", group: "conversation", filters: { folder: "Sent Items" } });
    const rowSent = sent.items.find((m) => byId(s, m.id).conv === "A")!;
    await db.update(folderState).set({ desiredFolder: "INBOX" }).where(eq(folderState.messageId, rowSent.id));
    const after = await svc.search(ctx, { q: WORD, sort: "date_desc", group: "conversation", filters: { folder: "Sent Items" } });
    const own = membersOf(s, "A", (l) => l.folder === "Sent Items").sort((x, y) => y.at - x.at);
    expect(after.items.find((m) => byId(s, m.id).conv === "A")?.id).toBe(own.find((l) => l.id !== rowSent.id)!.id);
  });

  it("one conversation of 250 strong matches beside twenty others: relevance reaches every conversation or says it is bounded", async () => {
    const { db, ctx, accountId, mailboxId } = await makeCtx(new Date(BASE_AT + 40 * 3_600_000));
    const big = await newThread(db, accountId, "Fernquell Lieferungen");
    // More than an arm's cut at the apps' page size (4 × 50), so without the grouped widening it fills the fused set.
    for (let k = 0; k < 250; k++) {
      await seedLetter(db, accountId, mailboxId, { subject: `Fernquell Lieferung ${k} fernquell`, from: "ops@fernquell.example", at: BASE_AT + k * 60_000, threadId: big });
    }
    for (let i = 0; i < 20; i++) {
      await seedLetter(db, accountId, mailboxId, { subject: `Rechnung ${i} Fernquell`, from: `kunde${i}@waldkraut.example`, at: BASE_AT - i * 3_600_000, threadId: null });
    }
    await searchIndexBackfillPass({ db: db as never, accountId });
    const keys: string[] = [];
    let cursor: string | undefined;
    let bounded = false;
    for (let guard = 0; guard < 30; guard++) {
      const p = await svc.search(ctx, { q: WORD, limit: 5, parts: "page", group: "conversation", ...(cursor ? { cursor } : {}) });
      keys.push(...p.items.map((m) => conversationKey(m)));
      if (p.nextCursor === null) { bounded = p.bounded; break; }
      cursor = p.nextCursor;
    }
    expect(new Set(keys).size, "no conversation twice").toBe(keys.length);
    expect(keys.length === 21 || bounded, `${keys.length} conversations walked, bounded ${String(bounded)}`).toBe(true);
    // At the apps' page size the heavy conversation is one row among all of them.
    const page = await svc.search(ctx, { q: WORD, limit: 50, parts: "page", group: "conversation" });
    expect(page.items).toHaveLength(21);
    expect(page.conversations).toBe(21);
  });

  it("the same letter in two of the person's mailboxes folds with its thread; a shared Message-ID alone groups nothing", async () => {
    const { db, ctx, accountId, mailboxId } = await makeCtx(new Date(BASE_AT + 40 * 3_600_000));
    const [second] = await db.insert(mailboxes).values({ accountId, provider: "imap", address: "info@lichtgrat.example" }).returning();
    const t = await newThread(db, accountId, "Kingfisher order");
    const copyA = await seedLetter(db, accountId, mailboxId, { subject: "Kingfisher order", from: "ops@waldkraut.example", at: BASE_AT, threadId: t, messageId: "<order-1@waldkraut.example>" });
    const copyB = await seedLetter(db, accountId, second!.id, { subject: "Kingfisher order", from: "ops@waldkraut.example", at: BASE_AT, threadId: t, messageId: "<order-1@waldkraut.example>" });
    const s1 = await seedLetter(db, accountId, mailboxId, { subject: "Kingfisher notice", from: "x@stranger.example", at: BASE_AT + 1000, threadId: null, messageId: "<same@stranger.example>" });
    const s2 = await seedLetter(db, accountId, mailboxId, { subject: "Kingfisher notice", from: "y@stranger.example", at: BASE_AT + 2000, threadId: null, messageId: "<same@stranger.example>" });
    await searchIndexBackfillPass({ db: db as never, accountId });
    const r = await svc.search(ctx, { q: "kingfisher", sort: "date_desc", group: "conversation" });
    const ids = r.items.map((m) => m.id);
    expect(ids.filter((id) => id === copyA || id === copyB)).toHaveLength(1);
    expect(ids).toContain(s1);
    expect(ids).toContain(s2);
    expect(r.conversations).toBe(3);
  });

  it("the store writes the conversation key exactly as core does, a held letter alone", async () => {
    const { db, ctx, s, accountId, mailboxId } = await world();
    await seedLetter(db, accountId, mailboxId, {
      subject: "Re: R&R", from: "stranger@elsewhere.example", at: BASE_AT, folder: "ohmail/Screener", threadId: s.threadOf.A,
    });
    const d = dialect(ctx.db);
    const folder = sql`coalesce(fs.desired_folder, m.native_locator->>'folder', 'INBOX')`;
    const rows = await d.exec(ctx.db, sql`select m.id, m.thread_id, ${folder} as folder, ${conversationKeySql(d, sql`m.thread_id`, sql`m.id`)} as k,
        ${searchConversationKeySql(d, sql`m.thread_id`, sql`m.id`, folder)} as sk
      from messages m left join folder_state fs on fs.message_id = m.id where m.account_id = ${ctx.accountId}`);
    expect(rows.length).toBe(s.letters.length + 1);
    for (const [id, threadId, place, k, sk] of rows) {
      const m = { id: String(id), threadId: threadId === null ? null : String(threadId) };
      expect(k).toBe(conversationKey(m));
      expect(sk).toBe(searchConversationKey(m, isHeldFolder(String(place))));
    }
    expect(rows.some(([, threadId]) => threadId === null)).toBe(true);
    expect(rows.some(([, threadId, place]) => threadId !== null && isHeldFolder(String(place)))).toBe(true);
  });
});

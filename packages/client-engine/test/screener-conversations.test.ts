import type { ScreenerHeldMail, ScreenerSenderDTO } from "@ohmail/wire";
import { describe, expect, it } from "vitest";
import { conversationKey, foldConversations, rowDecisions } from "../src/index.js";

/**
 * ONE ROW PER CONVERSATION (owner, 7 Dec 2026). Three people answered "Cosmiq Universe" and the Screener
 * drew three rows. Waiting people whose letters share a conversation are one row: its participants, its
 * newest letter, every member's letters of it and nothing else (the row holds what its decision moves),
 * and one decision per member over that member's letters of the conversation alone. A split row is its
 * members' own rows again; a claim is never folded in.
 */
let n = 0;
const letter = (thread: string | null, subject = "Re: Cosmiq Universe"): ScreenerHeldMail => ({
  id: `m${++n}`, subject, time: "09:00", body: "", ...(thread ? { threadId: thread } : {}),
});
const row = (address: string, name: string, held: ScreenerHeldMail[], extra: Partial<ScreenerSenderDTO> = {}): ScreenerSenderDTO => ({
  id: held.at(-1)!.id, segment: "waiting", from: { name, address }, initial: name[0]!, time: "09:00",
  scope: "sender", ai: null, held, derived: true, updatedAt: "2026-12-07T08:00:00.000Z", ...extra,
});

describe("the conversation fold", () => {
  const diana = row("diana@achermann.example", "Diana", [letter("t-cosmiq")]);
  const martina = row("martina@franck.example", "Martina", [letter("t-cosmiq")]);
  const gerritOther = letter("t-other", "Lunch");
  const gerrit = row("gerrit@achermann.example", "Gerrit", [gerritOther, letter("t-cosmiq")]);
  const kai = row("kai@elsewhere.example", "Kai", [letter("t-kai", "Hello")]);

  it("three waiting people in one conversation are one row, in the newest member's place", () => {
    const rows = foldConversations([gerrit, kai, martina, diana]);
    const [conversation, rest, other] = rows;
    expect(rows).toHaveLength(3);
    expect(other).toBe(kai);
    // The row's id is a letter it holds: the conversation's newest, never a member's other mail.
    expect(conversation!.id).toBe(gerrit.held[1]!.id);
    expect(rest!.conversationRest).toBe(conversationKey("t-cosmiq"));
    expect(conversation!.conversation?.key).toBe(conversationKey("t-cosmiq"));
    expect(conversation!.conversation?.members.map((m) => m.from.name)).toEqual(["Gerrit", "Martina", "Diana"]);
  });

  it("the row holds every member's letters of the conversation and nothing else, each with its author", () => {
    const [conversation] = foldConversations([gerrit, martina, diana]);
    const ids = conversation!.held.map((h) => h.id);
    expect(ids.sort()).toEqual([diana.held[0]!.id, martina.held[0]!.id, gerrit.held[1]!.id].sort());
    expect(ids).not.toContain(gerritOther.id);
    expect(conversation!.held.find((h) => h.id === martina.held[0]!.id)?.from?.address).toBe("martina@franck.example");
  });

  it("its decision is one per member, over that member's letters of the conversation alone, each named by one of them", () => {
    const [conversation] = foldConversations([gerrit, martina, diana]);
    const decisions = rowDecisions(conversation!);
    expect(decisions.map((d) => [d.sender.from.address, d.representative, d.ids])).toEqual([
      ["gerrit@achermann.example", gerrit.held[1]!.id, [gerrit.held[1]!.id]],
      ["martina@franck.example", martina.held[0]!.id, [martina.held[0]!.id]],
      ["diana@achermann.example", diana.held[0]!.id, [diana.held[0]!.id]],
    ]);
    // The moved set is exactly what the row says it holds.
    expect(decisions.flatMap((d) => d.ids).sort()).toEqual(conversation!.held.map((h) => h.id).sort());
  });

  it("the key stays the same when another reply arrives", () => {
    const later = row("ines@franck.example", "Ines", [letter("t-cosmiq")]);
    const before = foldConversations([gerrit, martina, diana])[0]!.conversation!.key;
    const after = foldConversations([later, gerrit, martina, diana])[0]!.conversation!.key;
    expect(after).toBe(before);
  });

  it("a member's letters outside the conversation stay on a row of their own, which files only them", () => {
    // Gerrit's newest letter is outside the conversation: his decide in it must still name a letter of it.
    const later = letter("t-other", "Dinner");
    const busy = row("gerrit@achermann.example", "Gerrit", [gerritOther, letter("t-cosmiq"), later]);
    const rows = foldConversations([busy, martina]);
    expect(rows).toHaveLength(2);
    const [conversation, rest] = rows;
    expect(rowDecisions(conversation!)[0]).toMatchObject({ representative: busy.held[1]!.id, ids: [busy.held[1]!.id] });
    expect(rest!.held.map((h) => h.id)).toEqual([gerritOther.id, later.id]);
    expect(rest!.id).toBe(later.id);
    expect(rowDecisions(rest!)).toEqual([{ sender: rest, representative: later.id, ids: [gerritOther.id, later.id] }]);
  });

  it("a row only the store's page backs joins its conversation by the thread its page named", () => {
    // The queue page carries the representative's thread into its stored row (`storeRow`), so a sender the
    // mirror does not hold joins the conversation like a mirrored one.
    const stored = { ...martina, stored: true as const };
    const [conversation] = foldConversations([diana, stored]);
    expect(conversation!.conversation?.members.map((m) => m.from.name)).toEqual(["Diana", "Martina"]);
    const blind = { ...stored, held: stored.held.map(({ threadId: _t, ...h }) => h) };
    expect(foldConversations([diana, blind]), "one with no thread named stays its own").toEqual([diana, blind]);
  });

  it("a split conversation is its members' own rows again", () => {
    const rows = foldConversations([gerrit, martina, diana], new Set([conversationKey("t-cosmiq")]));
    expect(rows).toEqual([gerrit, martina, diana]);
  });

  it("a claim is never folded in, and one waiting person is no conversation", () => {
    const claim = row("diana@achermann.example", "PayPal", [letter("t-cosmiq")], {
      checked: { reason: "impersonation", brand: "PayPal", domainShared: false, domain: "achermann.example" },
    });
    expect(foldConversations([claim, martina])).toEqual([claim, martina]);
    expect(rowDecisions(kai)).toEqual([{ sender: kai, representative: kai.id, ids: kai.held.map((h) => h.id) }]);
  });
});

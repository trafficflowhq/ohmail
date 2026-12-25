/**
 * ONE ROW PER CONVERSATION IN THE SCREENER (owner, 7 Dec 2026): when several waiting people's letters
 * belong to one conversation, the queue draws one row for it — its subject, its participants, its
 * newest letter — and one decision on that row is one decision per participant, each over their own
 * letters of that conversation alone and each their own rule. Pure: a fold over the waiting rows the
 * segments already derived, so the store's queue, the decide, Undo and the counts stay per sender.
 *
 * The wire's no-collapse contract holds: the conversation row's `held` is every member's letters of
 * the conversation, in full, and nothing else, so what the row says it holds is what its decision
 * moves. A row the person split is drawn as its members' own rows again.
 */
import type { ScreenerConversation, ScreenerHeldMail, ScreenerSenderDTO } from "@ohmail/wire";

/** A conversation row's stable key. */
export function conversationKey(threadId: string): string {
  return `thread:${threadId}`;
}

/** A row the fold may join to a conversation: a waiting sender nothing marks for a decision of its own. */
function joinable(row: ScreenerSenderDTO): boolean {
  // An identity claim, a list's claims and an unconfirmed company are decided on their own row,
  // where their sentence stands: a conversation's one press never carries them. A row only the store's
  // page backs joins by the thread its page named, like a mirrored one.
  return row.segment === "waiting" && !row.share && row.checked === undefined && row.conversation === undefined
    && row.conversationRest === undefined;
}

/**
 * THE FOLD. `rows` in the order they are drawn (newest sender first); `split` the conversation keys
 * the person split. A conversation takes the place of its newest member; a sender in two
 * conversations joins the one whose newest member comes first. Rows in no conversation, and every
 * row of a conversation with one waiting member, are returned as they were.
 */
export function foldConversations(
  rows: readonly ScreenerSenderDTO[],
  split: ReadonlySet<string> = new Set(),
): ScreenerSenderDTO[] {
  const byThread = new Map<string, number[]>();
  rows.forEach((row, index) => {
    if (!joinable(row)) return;
    for (const threadId of new Set(row.held.map((h) => h.threadId).filter((t): t is string => !!t))) {
      if (split.has(conversationKey(threadId))) continue;
      const at = byThread.get(threadId);
      if (at) at.push(index);
      else byThread.set(threadId, [index]);
    }
  });
  const candidates = [...byThread].filter(([, members]) => members.length >= 2).sort((a, b) => a[1][0]! - b[1][0]!);
  if (candidates.length === 0) return [...rows];

  // Each free index maps straight to its conversation, so the rest lookup below is one map hit, not a scan.
  const taken = new Map<number, ScreenerConversation>();
  const at = new Map<number, ScreenerSenderDTO>();
  for (const [threadId, indices] of candidates) {
    const free = indices.filter((i) => !taken.has(i));
    if (free.length < 2) continue;
    const row = conversationRow(threadId, free.map((i) => rows[i]!));
    at.set(free[0]!, row);
    for (const i of free) taken.set(i, row.conversation!);
  }
  const out: ScreenerSenderDTO[] = [];
  rows.forEach((row, index) => {
    const conversation = at.get(index);
    if (conversation) out.push(conversation);
    if (!taken.has(index)) {
      out.push(row);
      return;
    }
    // A member's letters outside the conversation stay on a row of their own: nothing held is hidden.
    const key = taken.get(index);
    const rest = key ? row.held.filter((h) => !(key.letters[row.id] ?? []).includes(h.id)) : [];
    if (key && rest.length > 0) {
      const last = rest.at(-1)!;
      out.push({ ...row, id: last.id, time: last.time, held: rest, conversationRest: key.key });
    }
  });
  return out;
}

/** The conversation's row: its newest member's, holding every member's letters of the conversation. */
function conversationRow(threadId: string, members: readonly ScreenerSenderDTO[]): ScreenerSenderDTO {
  const newest = members[0]!;
  const letters: Record<string, string[]> = {};
  const held: ScreenerHeldMail[] = [];
  // Oldest member first, each one's letters oldest first: the order every preview renders.
  for (const member of [...members].reverse()) {
    const mine = member.held.filter((h) => h.threadId === threadId);
    letters[member.id] = mine.map((h) => h.id);
    held.push(...mine.map((h) => ({ ...h, from: member.from })));
  }
  const conversation: ScreenerConversation = {
    key: conversationKey(threadId),
    threadId,
    subject: held.at(-1)?.subject ?? "",
    members: [...members],
    letters,
  };
  // The row's id is a letter it holds: the newest of the conversation, never a member's other mail.
  const last = held.at(-1)!;
  return { ...newest, id: last.id, time: last.time, held, conversation };
}

/**
 * WHAT ONE DECISION ON A ROW MOVES, per sender: a conversation's members each over their own letters
 * of it, named by a letter of it (`representative`); any other row its sender over the letters it
 * holds (a member's rest row, only its own).
 */
export function rowDecisions(
  row: ScreenerSenderDTO,
): Array<{ sender: ScreenerSenderDTO; representative: string; ids: string[] }> {
  if (!row.conversation) {
    const ids = row.held.map((h) => h.id);
    return [{ sender: row, representative: row.id, ids }];
  }
  return row.conversation.members.map((member) => {
    const ids = [...(row.conversation!.letters[member.id] ?? [])];
    // A letter of the conversation itself: the decide resolves it, and its sender is the member.
    return { sender: member, representative: ids.at(-1) ?? member.id, ids };
  });
}

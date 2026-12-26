/**
 * THE SCREENER VIEW'S CONVERSATION ROWS (owner, 7 Dec 2026): waiting people answering one conversation
 * are drawn as one row (`@ohmail/client-engine#foldConversations`), and a decision on it is one
 * decision per participant, each over their own letters of the conversation alone.
 */
import type { ScreenerSenderDTO } from "@ohmail/wire";
import { rowDecisions, senderKey } from "@ohmail/client-engine";
import { useEngineOrNull } from "../engine/context.js";
import { screenerPressRefused } from "../press/rules-posture.js";
import { nextAfterDecision } from "./next-sender.js";
import type { DecideInput } from "./view-parts.js";
import type { ViewRow } from "./view.js";
import type { DecisionDestination } from "./decision.js";
import {
  relaysShare,
  type ConfirmedBulkDecision,
  type ConfirmedSenders,
  type DecideOptions,
  type ScreenerState,
} from "./screener-state.js";

/**
 * WHAT ONE PRESS ON THESE ROWS FILES: every sender in them on their own address, over the letters their rows show
 * and no others. Someone in a conversation's row and in the row beside it is one sender with both rows' letters.
 */
export function confirmRows(
  rows: readonly ScreenerSenderDTO[],
  dest: DecisionDestination,
  read?: boolean,
  /** The one-click requests the press may send for a row; none for people answering one another. */
  requestsOf: (row: ScreenerSenderDTO, ids: readonly string[]) => readonly string[] = () => [],
  /** The senders of these rows the press speaks for, each by the letter that names them; absent, every one. */
  only?: ReadonlySet<string>,
): ConfirmedSenders {
  const confirmed = new Map<string, ConfirmedBulkDecision>();
  for (const row of rows)
    for (const { sender, representative, ids } of rowDecisions(row)) {
      if (only && !only.has(representative)) continue;
      const key = senderKey(sender.from.address);
      const was = confirmed.get(key);
      const shown = ids.length ? ids : [representative];
      confirmed.set(key, {
        scope: "sender",
        dest,
        read,
        ids: [...new Set([...(was?.ids ?? []), ...shown])],
        unsubscribeIds: [
          ...new Set([
            ...(was?.unsubscribeIds ?? []),
            ...(row.conversation || relaysShare(row) ? [] : requestsOf(row, shown)),
          ]),
        ],
      });
    }
  return confirmed;
}

/**
 * A CONVERSATION'S ONE DECISION, one per participant: each member is decided over their own letters of
 * the conversation alone (the confirmed ids), on their own address, each their own rule, as one bulk
 * under one Undo. No unsubscribe is sent for people answering one another.
 */
export function decideConversation(
  state: ScreenerState,
  row: ScreenerSenderDTO,
  dest: DecisionDestination,
): void {
  state.applyAll(() => "sender", confirmRows([row], dest));
}

/** One row's decision: a conversation's for each participant in it, any other row's as it always was. */
export function decideOne(
  state: ScreenerState,
  row: ScreenerSenderDTO,
  dest: DecisionDestination,
  opts: DecideOptions,
): void {
  if (row.conversation) decideConversation(state, row, dest);
  // A member's rest row files the letters it holds and none of the conversation's.
  else if (row.conversationRest)
    state.decide(row, dest, { ...opts, scope: "sender", confirmedIds: row.held.map((h) => h.id) });
  else state.decide(row, dest, opts);
}

/** A row press acts on that sender. Only a decision on the open sender advances the reader. */
export function rowChoices(
  input: DecideInput,
  decideRow: (sender: ScreenerSenderDTO, dest: DecisionDestination) => void,
) {
  const { segment, state, isRow, openId, ids } = input;
  const canCorrect =
    segment !== "waiting" && state.role.mode === "organizer" && !screenerPressRefused(state.role);
  const choose = (row: ViewRow, dest: DecisionDestination) => {
    const sender = "pinned" in row ? row.sender : row;
    if (!isRow(sender.id) || state.isExiting(sender.id)) return;
    if (segment === "waiting") return decideRow(sender, dest);
    if (!canCorrect) return;
    if (segment === "screened" && dest !== "screened") state.allowScreened(sender, dest);
    else if (segment === "spam" && dest !== "spam" && "pinned" in row) state.notSpamToPlace(row, dest);
    else return;
    input.closeShown();
    if (sender.id === openId)
      input.left(nextAfterDecision(ids, openId, (id) => isRow(id) && !state.isExiting(id)));
  };
  return { canCorrect, choose };
}

/** Ask a held letter's body once more: a person's press, the one way past a server that refused. */
export function useRetryBody(): (id: string) => void {
  const engine = useEngineOrNull();
  return (id) => void engine?.hydrateBody(id, { retry: true });
}

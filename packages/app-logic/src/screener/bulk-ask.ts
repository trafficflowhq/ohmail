/** WHAT IS ASKED ABOUT SEVERAL SENDERS AT ONCE: every waiting one, every suggestion, or the ticked rows. */
import type { ScreenerSenderDTO } from "@ohmail/wire";
import { useEffect, useState } from "react";
import { domainOfAddress, rowDecisions, senderKey } from "@ohmail/client-engine";
import type { ScreenerAcknowledgement } from "@trafficflow/core/screener-acknowledgements";
import { useScreenerAcknowledgements } from "../consent/consent-row.js";
import { useEngineOrNull } from "../engine/context.js";
import { screenerPressRefused as refused } from "../press/rules-posture.js";
import { DECISION_QUIET, type DecisionDestination, type DecisionScope } from "./decision.js";
import { filterGroupOf, type ScreenerFilterId } from "./filter.js";
import type { KeySegment } from "./keys.js";
import {
  acceptDestOf,
  type ConfirmedBulkDecision,
  type ConfirmedSenders,
  type ScreenerState,
} from "./screener-state.js";
import { confirmRows } from "./view-conversation.js";
import type { ViewRow } from "./view.js";

type BulkKind = "allSpam" | "applySuggestions" | "picked" | "pickedSpam";
interface BulkDraft {
  readonly engine: ReturnType<typeof useEngineOrNull>;
  readonly account: ScreenerState["accountScope"];
  readonly kind: BulkKind;
  readonly senders: ConfirmedSenders;
}

/** A yes to every waiting sender can stand for the next time. A yes to the ticked ones is theirs alone. */
const bulkAcknowledgement: Partial<Record<BulkKind, ScreenerAcknowledgement>> = {
  allSpam: "bulkSpamUnsubscribe",
  applySuggestions: "applySuggestions",
};

const unsubscribeCount = (senders: ConfirmedSenders): number =>
  new Set([...senders.values()].flatMap((entry) => entry.unsubscribeIds)).size;

/** Keep only the senders and letters still eligible under the confirmation's original scope. */
function stillWaiting(
  confirmed: ConfirmedSenders | undefined,
  rowIds: ReadonlyMap<string, ReadonlySet<string>>,
): ConfirmedSenders {
  const remaining = new Map<string, ConfirmedBulkDecision>();
  for (const [key, entry] of confirmed ?? []) {
    const own = rowIds.get(key);
    if (!own || !entry.ids.some((id) => own.has(id))) continue;
    const visible = lettersInReach(rowIds, key, entry.scope);
    const ids = entry.ids.filter((id) => visible.has(id));
    remaining.set(key, {
      ...entry,
      ids,
      unsubscribeIds: entry.unsubscribeIds.filter((id) => visible.has(id)),
    });
  }
  return remaining;
}

/** Every sender in these rows, once, and the letters the rows show of each. */
function sendersIn(rows: readonly ScreenerSenderDTO[]) {
  const senders = new Map<string, ScreenerSenderDTO>();
  for (const { sender } of rows.flatMap(rowDecisions)) {
    const key = senderKey(sender.from.address);
    if (!senders.has(key)) senders.set(key, sender);
  }
  const letters = [...confirmRows(rows, "screened")].map(([key, { ids }]) => [key, new Set(ids)] as const);
  return { senders, ids: new Map(letters) };
}

/** Every letter of the address, or of its whole domain where the decision reaches that far. */
function lettersInReach(
  rowIds: ReadonlyMap<string, ReadonlySet<string>>,
  key: string,
  scope: DecisionScope,
): ReadonlySet<string> {
  if (scope === "sender") return rowIds.get(key) ?? new Set();
  const same = [...rowIds].filter(([other]) => domainOfAddress(other) === domainOfAddress(key));
  return new Set(same.flatMap(([, ids]) => [...ids]));
}

/** The letters among these a one-click request may be sent for. */
function mayAsk(
  state: ScreenerState,
  row: ScreenerSenderDTO,
  scope: DecisionScope,
  ids: readonly string[],
): readonly string[] {
  const asked = state.bulkUnsubscribeIds?.(row, scope, ids);
  return asked ?? ((state.unsubClaimOf?.(row, scope) ?? "none") === "none" ? [] : ids);
}

/** Every bulk action shares one account-bound snapshot of its senders, including unsubscribe requests. */
export function useBulkAsk(
  state: ScreenerState,
  segment: KeySegment,
  scopeOf: (row: ScreenerSenderDTO) => DecisionScope,
  simulated: boolean,
  active: ScreenerFilterId | null,
  /** The list's own rows: a conversation is one of them, and ticks name them. */
  rows: readonly ViewRow[],
) {
  const engine = useEngineOrNull();
  const acknowledgements = useScreenerAcknowledgements();
  const [draft, setDraft] = useState<BulkDraft | null>(null);
  const onPicks = draft?.kind === "picked" || draft?.kind === "pickedSpam";
  const current =
    segment === "waiting" &&
    draft?.engine === engine &&
    draft.account === state.accountScope &&
    !(onPicks && refused(state.role))
      ? draft
      : null;
  const waiting = state.waiting.filter(
    (row) => !state.isExiting(row.id) && (active === null || filterGroupOf(row) === active),
  );
  const drawn = rows.filter(
    (row): row is ScreenerSenderDTO => !("pinned" in row) && !state.isExiting(row.id),
  );
  const asked = sendersIn(onPicks ? drawn : waiting);
  const remaining = stillWaiting(current?.senders, asked.ids);
  const requests = unsubscribeCount(remaining);
  const reconcileDraft = () => {
    if (!draft) return;
    if (!current || !remaining.size) {
      setDraft(null);
      return;
    }
    if (
      remaining.size !== current.senders.size ||
      [...remaining].some(([key, entry]) => entry.ids.length !== current.senders.get(key)?.ids.length)
    )
      setDraft({ ...current, senders: remaining });
  };
  useEffect(reconcileDraft);
  const file = (kind: BulkKind, senders: ConfirmedSenders) => {
    if (refused(state.role)) return;
    if (kind === "allSpam")
      state.markAllSpam(
        () => "sender",
        (row) => senders.has(senderKey(row.from.address)),
        senders,
      );
    else state.applyAll(scopeOf, senders, kind === "picked" || kind === "pickedSpam");
  };
  const requestsOf = (
    row: ScreenerSenderDTO,
    dest: DecisionDestination,
    scope: DecisionScope,
    ids: readonly string[],
  ) => (simulated || !DECISION_QUIET.has(dest) ? [] : mayAsk(state, row, scope, ids));
  const busy = () => current !== null || refused(state.role) || state.applying != null;
  const begin = (kind: "allSpam" | "applySuggestions") => {
    if (busy()) return;
    const { ids: rowIds } = sendersIn(waiting);
    const senders = new Map(
      waiting.flatMap((row) => {
        const key = senderKey(row.from.address);
        const dest = kind === "allSpam" ? "spam" : acceptDestOf(row);
        if (!dest) return [];
        const scope = kind === "applySuggestions" ? scopeOf(row) : "sender";
        const ids = [...lettersInReach(rowIds, key, scope)];
        return [[key, { scope, dest, ids, unsubscribeIds: requestsOf(row, dest, scope, ids) }] as const];
      }),
    );
    if (!senders.size) return;
    const sendsRequests = unsubscribeCount(senders) > 0;
    if (
      (sendsRequests && acknowledgements.has(bulkAcknowledgement[kind]!)) ||
      (kind === "applySuggestions" && !sendsRequests)
    )
      file(kind, senders);
    else setDraft({ engine, account: state.accountScope, kind, senders });
  };
  return {
    bulk: {
      spamAllCount: active === null ? state.spamAllCount : waiting.length,
      suggestedCount: active === null ? state.suggestedCount : active === "none" ? 0 : waiting.length,
    },
    question:
      current && remaining.size > 0
        ? {
            kind: current.kind,
            senders: [...asked.senders].flatMap(([key, sender]) => (remaining.has(key) ? [sender] : [])),
            unsubscribeCount: requests,
          }
        : null,
    close: () => setDraft(null),
    begin,
    /** The ticked senders, each by a letter. Only a press that would send requests asks first, for these alone. */
    beginPicked: (ids: readonly string[], dest: DecisionDestination, read = false) => {
      if (busy()) return;
      const ask = (row: ScreenerSenderDTO, letters: readonly string[]) =>
        requestsOf(row, dest, "sender", letters);
      const senders = confirmRows(drawn, dest, read, ask, new Set(ids));
      const kind = dest === "spam" ? "pickedSpam" : "picked";
      if (!senders.size) return;
      if (unsubscribeCount(senders) > 0) setDraft({ engine, account: state.accountScope, kind, senders });
      else file(kind, senders);
    },
    answer: (yes: boolean) => {
      setDraft(null);
      if (yes && current && remaining.size) {
        const said = bulkAcknowledgement[current.kind];
        if (said && requests > 0 && !refused(state.role)) acknowledgements.remember?.(said);
        file(current.kind, remaining);
      }
    },
  };
}

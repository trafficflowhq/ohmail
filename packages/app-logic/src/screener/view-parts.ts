/**
 * THE VIEW'S PARTS: what is asked of the person before anything leaves (Mark all spam's question, the unsubscribe
 * question), the one way a decision leaves, what stands open beside the open sender, and the open letters' bodies.
 */
import type { ScreenerSenderDTO } from "@ohmail/wire";
import { useEffect, useRef, useState } from "react";
import { BODY_FETCH_TIMEOUT_MS, domainOfAddress, senderKey } from "@ohmail/client-engine";
import { useEngineOrNull } from "../engine/context.js";
import { screenerPressRefused as refused } from "../press/rules-posture.js";
import type { ScreenerAcknowledgement } from "@trafficflow/core/screener-acknowledgements";
import { useScreenerAcknowledgements } from "../consent/consent-row.js";
import { scopeMayMount, type StorageScope } from "../storage/scope.js";
import type { DecisionDestination, DecisionScope } from "./decision.js";
import type { KeySegment } from "./keys.js";
import { nextAfterDecision } from "./next-sender.js";
import type { ConfirmedBulkDecision, ConfirmedSenders, ScreenerState } from "./screener-state.js";
import { filterGroupOf, type ScreenerFilterId } from "./filter.js";
import { acceptDestOf } from "./screener-state.js";
import type { ScreenerAsk, ScreenerShown } from "./view.js";
import { decideOne, rowChoices } from "./view-conversation.js";

export { refused };

type BulkKind = "allSpam" | "applySuggestions" | "picked";
const bulkAcknowledgement: Record<BulkKind, ScreenerAcknowledgement> = {
  allSpam: "bulkSpamUnsubscribe",
  applySuggestions: "applySuggestions",
  picked: "bulkScreenOutUnsubscribe",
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
    const visible =
      entry.scope === "sender"
        ? own
        : new Set(
            [...rowIds]
              .filter(([from]) => domainOfAddress(from) === domainOfAddress(key))
              .flatMap(([, ids]) => [...ids]),
          );
    const ids = entry.ids.filter((id) => visible.has(id));
    remaining.set(key, {
      ...entry,
      ids,
      unsubscribeIds: entry.unsubscribeIds.filter((id) => visible.has(id)),
    });
  }
  return remaining;
}

/** Both bulk actions share one account-bound snapshot of the selected group, including unsubscribe requests. */
export function useBulkAsk(
  state: ScreenerState,
  segment: KeySegment,
  scopeOf: (row: ScreenerSenderDTO) => DecisionScope,
  simulated: boolean,
  active: ScreenerFilterId | null = null,
) {
  const engine = useEngineOrNull();
  const acknowledgements = useScreenerAcknowledgements();
  const [draft, setDraft] = useState<{
    engine: typeof engine;
    account: ScreenerState["accountScope"];
    kind: BulkKind;
    senders: ConfirmedSenders;
  } | null>(null);
  const current =
    segment === "waiting" && draft?.engine === engine && draft.account === state.accountScope ? draft : null;
  const waiting = state.waiting.filter(
    (row) => !state.isExiting(row.id) && (active === null || filterGroupOf(row) === active),
  );
  const rowIds = new Map(
    waiting.map((row) => [
      senderKey(row.from.address),
      new Set(row.held.length ? row.held.map((letter) => letter.id) : [row.id]),
    ]),
  );
  const remaining = stillWaiting(current?.senders, rowIds);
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
    else state.applyAll(scopeOf, senders);
  };
  const begin = (
    kind: BulkKind,
    picked?: { ids: readonly string[]; dest: DecisionDestination; read: boolean },
  ) => {
    if (current || refused(state.role) || state.applying != null) return;
    const chosen = picked ? new Set(picked.ids) : null;
    const senders = new Map(
      waiting.flatMap((row) => {
        if (chosen && !chosen.has(row.id)) return [];
        const key = senderKey(row.from.address);
        const dest = picked?.dest ?? (kind === "allSpam" ? "spam" : acceptDestOf(row));
        if (!dest) return [];
        const scope = kind === "applySuggestions" ? scopeOf(row) : "sender";
        const ids =
          scope === "sender"
            ? [...(rowIds.get(key) ?? [])]
            : [
                ...new Set(
                  [...rowIds]
                    .filter(([other]) => domainOfAddress(other) === domainOfAddress(key))
                    .flatMap(([, ids]) => [...ids]),
                ),
              ];
        const demoting = dest === "spam" || dest === "screened";
        const unsubscribeIds =
          !demoting || simulated
            ? []
            : (state.bulkUnsubscribeIds?.(row, scope, ids) ??
              ((state.unsubClaimOf?.(row, scope) ?? "none") === "none" ? [] : ids));
        return [[key, { scope, dest, ids, unsubscribeIds, read: picked?.read }] as const];
      }),
    );
    if (!senders.size) return;
    const sendsRequests = unsubscribeCount(senders) > 0;
    if (
      (sendsRequests && acknowledgements.has(bulkAcknowledgement[kind])) ||
      (kind === "applySuggestions" && !sendsRequests) ||
      (picked && picked.dest !== "screened" && picked.dest !== "spam")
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
            senders: waiting.filter((row) => remaining.has(senderKey(row.from.address))),
            unsubscribeCount: requests,
          }
        : null,
    close: () => setDraft(null),
    begin: (kind: Exclude<BulkKind, "picked">) => begin(kind),
    beginPicked: (ids: readonly string[], dest: DecisionDestination, read = false) =>
      begin(dest === "spam" ? "allSpam" : "picked", { ids, dest, read }),
    answer: (yes: boolean) => {
      setDraft(null);
      if (yes && current && remaining.size) {
        if (requests > 0 && !refused(state.role))
          acknowledgements.remember?.(bulkAcknowledgement[current.kind]);
        file(current.kind, remaining);
      }
    },
  };
}

/** One fetch, one slot's wait, and time for the mirror to publish the answer. */
export const HELD_BODY_STALL_MS = BODY_FETCH_TIMEOUT_MS * 2 + 3_000;

/**
 * THE MOUNTED LETTERS' BODIES ASK AS ONE URGENT REQUEST: a person is reading them, so they do not queue behind
 * background work. Keyed on the exact ids, so it asks again when the open sender changes, never when a body lands.
 * Asking is all it does: no letter turns read.
 */
export function useHeldBodies(ids: readonly string[]): void {
  const engine = useEngineOrNull();
  const key = ids.join(",");
  useEffect(() => {
    if (engine !== null && key !== "") void engine.hydrateBodies(key.split(","), { urgent: true });
  }, [engine, key]);
}

/**
 * What stands open beside the open sender, for the sender it was opened on: opening another closes it, unless the
 * press that opened the sender opened it too (a right click). A section of its own starts with nothing open.
 */
export function useShown(openId: string | null, segment: KeySegment) {
  const [shown, setShown] = useState<ScreenerShown>(null);
  const after = useRef<ScreenerShown>(null);
  useEffect(() => setShown(null), [segment]);
  useEffect(() => {
    setShown(after.current);
    after.current = null;
  }, [openId]);
  /** Open `then` with the sender a press opens: at once where it is open already. */
  const openWith = (id: string, then: ScreenerShown) => {
    if (id === openId) setShown(then);
    else after.current = then;
  };
  return { shown, setShown, openWith };
}

export interface DecideInput {
  readonly state: ScreenerState;
  readonly segment: KeySegment;
  readonly openId: string | null;
  /** The open waiting sender nobody has decided yet. */
  readonly openWaiting: ScreenerSenderDTO | null;
  /** The demo shows the courtesy in its copy, but sends no unsubscribe request. */
  readonly simulated?: boolean;
  /** Every id the section walks, and whether one is still a row to move to. */
  readonly ids: readonly string[];
  readonly isRow: (id: string) => boolean;
  readonly scopeOf: (s: ScreenerSenderDTO) => DecisionScope;
  /** What follows a decision that left: the menus close, the next sender opens (none: nothing is open). */
  readonly left: (next: string | null) => void;
  readonly closeShown: () => void;
}

/** The old browser key is still swept when an account is erased. */
export function unsubscribeSeenKey(scope: StorageScope): string {
  if (!scopeMayMount(scope)) throw new Error("Unsubscribe disclosure has no owner");
  return "ohmail.screener.unsubscribeSeen." + scope;
}

const unsubscribeKind = (dest: DecisionDestination): ScreenerAcknowledgement =>
  dest === "spam" ? "spamUnsubscribe" : "screenOutUnsubscribe";

/**
 * THE ONE WAY A DECISION LEAVES: the model's `decide`, once any question before it has its yes. Screen out and Spam
 * that would send a one-click unsubscribe ask first: no request leaves before its yes. A refused press (a reader's
 * install that may not decide) moves nothing: the person stays on that sender.
 */
export function useDecide(input: DecideInput) {
  const { state, openWaiting, scopeOf } = input;
  const [decisionMotion, setDecisionMotion] = useState(0);
  const engine = useEngineOrNull();
  const account = state.accountScope;
  const acknowledgements = useScreenerAcknowledgements();
  const [draft, setUnsub] = useState<{
    engine: typeof engine;
    account: typeof account;
    ask: Extract<ScreenerAsk, { kind: "unsub" }>;
  } | null>(null);
  const unsub =
    input.segment === "waiting" && draft?.engine === engine && draft.account === account ? draft.ask : null;
  const openSender = openWaiting === null ? null : senderKey(openWaiting.from.address);
  useEffect(() => setUnsub(null), [input.segment, openSender, engine, account]);
  /* `stay`: a row's own press on a sender that is not the open one leaves the selection where it is. */
  const leave = (
    sender: ScreenerSenderDTO,
    dest: DecisionDestination,
    read: boolean,
    scope: DecisionScope,
    stay = false,
    applyRetro?: boolean,
    unsubscribeIds?: readonly string[],
    alwaysFrom?: string,
  ) => {
    const next = nextAfterDecision(input.ids, sender.id, (id) => input.isRow(id) && !state.isExiting(id));
    input.closeShown();
    // The derived card's existing branch applies no retro pass and still moves the Inbox mail it shows.
    // An explicit false would select the separate sheet branch and leave those messages behind.
    const retro = applyRetro === false && sender.derived === true && !sender.share ? undefined : applyRetro;
    decideOne(state, sender, dest, {
      read,
      scope,
      applyRetro: retro,
      unsubscribeIds,
      ...(alwaysFrom ? { alwaysFrom } : {}),
    });
    if (refused(state.role) || stay) return;
    input.left(next);
    if (next !== null) setDecisionMotion((n) => n + 1);
  };
  const decideOrAsk = (
    sender: ScreenerSenderDTO,
    dest: DecisionDestination,
    read: boolean,
    scope: DecisionScope,
    stay: boolean,
    applyRetro?: boolean,
  ) => {
    const unsubDest = dest === "screened" || dest === "spam";
    const noRule = !unsubDest || input.simulated || refused(state.role);
    const claim = noRule || sender.conversation ? "none" : state.unsubClaimOf(sender, scope); // a conversation sends none
    if (noRule || claim === "none") {
      leave(sender, dest, read, scope, stay, applyRetro);
      return;
    }
    const rows = decisionRows(state, sender, scope);
    const ids = [...new Set(rows.flatMap((row) => row.held.map((letter) => letter.id)))];
    const unsubscribeIds = state.bulkUnsubscribeIds?.(sender, scope, ids) ?? ids;
    // Empty grant — a search may have left only a sender that offers none: file with an empty grant, no question about nobody.
    if (unsubscribeIds.length === 0 || acknowledgements.has(unsubscribeKind(dest))) {
      leave(sender, dest, read, scope, stay, applyRetro, unsubscribeIds);
      return;
    }
    input.closeShown();
    setUnsub({
      engine,
      account,
      ask: {
        kind: "unsub",
        sender,
        dest,
        read,
        scope,
        applyRetro,
        claim,
        unsubscribeIds,
        /* The senders a request goes to, never everybody the press files. */
        senders: rows.filter((row) => row.held.some(({ id }) => unsubscribeIds.includes(id))).length,
      },
    });
  };
  const decide = (dest: DecisionDestination, read: boolean, applyRetro?: boolean, alwaysFrom?: string) => {
    if (openWaiting === null) return;
    if (openWaiting.share) {
      const learn = dest === "ohbox" && openWaiting.share.address === alwaysFrom ? alwaysFrom : undefined;
      leave(openWaiting, dest, read, "sender", false, false, undefined, learn);
      return;
    }
    const scope = scopeOf(openWaiting);
    decideOrAsk(openWaiting, dest, read, scope, false, applyRetro);
  };
  const decideRow = (sender: ScreenerSenderDTO, dest: DecisionDestination) => {
    if (sender.id === input.openId) return decide(dest, false);
    const scope = scopeOf(sender);
    decideOrAsk(sender, dest, false, scope, true);
  };
  const answerUnsub = (yes: boolean) => {
    const asked = unsub;
    setUnsub(null);
    if (yes && asked !== null) {
      if (!refused(state.role)) acknowledgements.remember?.(unsubscribeKind(asked.dest));
      leave(
        asked.sender,
        asked.dest,
        asked.read,
        asked.scope,
        asked.sender.id !== input.openId,
        asked.applyRetro,
        asked.unsubscribeIds,
      );
    }
  };
  const actions = rowChoices(input, decideRow);
  return { decide, ...actions, answerUnsub, unsub, dropUnsub: () => setUnsub(null), decisionMotion };
}

function decisionRows(state: DecideInput["state"], sender: ScreenerSenderDTO, scope: DecisionScope) {
  const domain = domainOfAddress(senderKey(sender.from.address));
  return [
    sender,
    ...state.waiting.filter(
      (row) =>
        scope === "domain" &&
        row.id !== sender.id &&
        domainOfAddress(senderKey(row.from.address)) === domain &&
        !state.isExiting(row.id),
    ),
  ];
}

/** The first of the closers that stands, or null where nothing is open. */
export function firstOf(closers: readonly (false | (() => void))[]): (() => void) | null {
  return closers.find((c): c is () => void => c !== false) ?? null;
}

/** j and k: the row below and the row above the open one, clamped at the list's ends. */
export function walk(
  ids: readonly string[],
  openId: string | null,
  to: (id: string) => void,
): { down: (() => void) | null; up: (() => void) | null } {
  const at = openId === null ? -1 : ids.indexOf(openId);
  const next = ids[at + 1];
  const prev = at > 0 ? ids[at - 1] : undefined;
  return {
    down: next === undefined ? null : () => to(next),
    up: prev === undefined ? null : () => to(prev),
  };
}

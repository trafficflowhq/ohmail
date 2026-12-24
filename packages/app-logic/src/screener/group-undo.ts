import type {
  EngineMutation,
  RuleEntity as RuleDTO,
  ScreenerRuleRelease,
  ScreenerSenderDTO,
} from "@ohmail/wire";
import { canonicalDestination } from "@trafficflow/core/folder-name";
import type { RoutingSendResult } from "../press/routing-undo.js";
import type { KeptReleaseRecord } from "./kept-release.js";

/**
 * ONE GROUP'S UNDO, OWNING THE ORIGINAL PRESS AND ITS RECEIPTS.
 *
 * A press over several ticked senders raises one report and one Undo, but each sender's press is a
 * DIFFERENT ending by the time the Undo is taken: the window may still hold it (cancelled, never
 * sent), it may have committed and been answered (reversed from the actual writes and their answers),
 * a newer decision may have replaced it (excluded whole), or the jar may have lost it and sent it at
 * once. This controller keeps each press's ending beside its record, so the Undo reverses what
 * really landed — by the server's own proof, never a guess from address, sequence or optimistic id —
 * and says nothing at all over a sender it could not take back.
 *
 * It lives in its own file because the Screener state is at its lint limits; the group's controller
 * is the one piece that does not belong inside a 4000-line hook.
 */

/** An armed decision's pending entry, held as an opaque token so a replacement is told apart. */
export type DecisionToken = object;

/**
 * WHAT A RELEASE PRESS HANDS THE GROUP at hold time, and what the group hands back to learn the
 * press's ending: the actual writes and their answers at dispatch start, a replacement, and whether
 * the window took the hold (so the group can tell a held press from one the jar lost and sent).
 */
export interface PressObserver {
  onSend: (mutations: readonly EngineMutation[], answers: Promise<readonly RoutingSendResult[]>) => void;
  onSuperseded: () => void;
  held: (isHeld: boolean) => void;
  cancelled: (took: boolean) => void;
}

export interface GroupUndoDeps {
  /** The routing window holding the presses: cancel and restart, both named by press id. */
  window: {
    cancel: (address: string, id: string) => boolean;
    restart: (address: string, pressId?: string) => boolean;
  };
  /** Take back an armed decision by id, only while `token` is still that id's pending entry. */
  cancelDecision: (id: string, token: DecisionToken) => boolean;
  /** Restart an armed decision's own commit timer, only while `token` is still its pending entry. */
  rearmDecision: (id: string, token: DecisionToken) => boolean;
  /** The pending entry of a decision id, captured at collection to tell a replacement apart. */
  pendingOf: (id: string) => DecisionToken | undefined;
  /** Drop an ask-again override by key; true when it was there. */
  deleteOverride: (id: string) => boolean;
  /** The rules as they were before the press — the only place a creation's prior row can be read. */
  prePressRules: readonly RuleDTO[];
  /** A rule as this device knows it now: another window may have changed it since the press. */
  ruleNow: (ruleId: string) => RuleDTO | undefined;
  /** Whether this device heard that the rule was deleted, by this window or another. */
  ruleDeleted: (ruleId: string) => boolean;
  /** Whether a pin for this sender already stands, so it is never listed twice. */
  pinned: (senderId: string) => boolean;
  /** Put a pin back at its place. */
  pin: (sender: ScreenerSenderDTO, at: number) => void;
  /** Rerender once the group's state moved. */
  bump: () => void;
}

/** What a press became by Undo time, and the only ending the Undo reads. */
type EntryState = "opening" | "held" | "sent" | "superseded" | "cancelled" | "lost";

interface Entry {
  id: string;
  address: string;
  kind: "window" | "decision" | "override";
  state: EntryState;
  /** The ACTUAL writes the dispatch sent, paired by index with `results`. */
  mutations?: readonly EngineMutation[];
  /** Their ordered answers — awaited once, cached, never re-sent. */
  answers?: Promise<readonly RoutingSendResult[]>;
  results?: readonly RoutingSendResult[];
  /** A decision's pending entry, for the identity check before cancel or rearm. */
  token?: DecisionToken;
}

export interface GroupUndo {
  /** Register a window press before its hold, and take the observer its ending is reported through. */
  register: (press: { id: string; address: string }) => PressObserver;
  /** Take a record's hold — a decision's pending entry or an override key — at collection. */
  adopt: (record: KeptReleaseRecord) => void;
  /** Cancel every hold still open; a success is cached, a failure proves nothing. Idempotent. */
  cancelAll: () => boolean;
  /** Restart every still-held press's own clock from now, when the report reaches the screen. */
  rearm: () => void;
  /** The way back per record, read off each press's ending — the builder the Undo dispatches. */
  buildInverses: (records: readonly KeptReleaseRecord[]) => EngineMutation[];
  /** Resolve once every ORIGINAL sent answer has settled, so no reversal is guessed in flight. */
  settled: () => Promise<boolean>;
  /** Whether some sender's reversal was skipped, so the whole-group success cannot be said. */
  hasSkipped: () => boolean;
}

/** The reverse of the release that actually went: the same letters, the other way. */
const swapRelease = (
  actual: ScreenerRuleRelease | undefined,
  fallback: ScreenerRuleRelease | undefined,
): ScreenerRuleRelease | undefined => {
  if (actual === undefined) return fallback;
  return { messageIds: [...actual.messageIds], from: actual.to, to: actual.from };
};

/**
 * THE REVERSALS OF ONE SENT PRESS, paired by index: each write beside the answer it came back as.
 * Only a confirmed answer is reversed; a refusal, an organizer's wait or an absent answer owes
 * nothing. A confirmed UPDATE is matched against the saved pre-press restoration by its exact rule
 * id and reverses the release that ACTUALLY went. A confirmed CREATE deletes the row the server
 * proved it minted (`ruleCreated` on the 201) and nothing else; a 200 may only restore a known
 * previous row of that exact id, and with no safe prior the rule inverse is omitted and the group's
 * whole success suppressed — a creation is never inferred from address, sequence or optimistic id.
 */
const pairSent = (
  prePressRules: readonly RuleDTO[],
  entry: Entry,
  record: KeptReleaseRecord,
  skip: () => void,
): EngineMutation[] => {
  const back: EngineMutation[] = [];
  const mutations = entry.mutations ?? [];
  const results = entry.results ?? [];
  for (let index = 0; index < mutations.length; index++) {
    const mutation = mutations[index]!;
    const result = results[index];
    if (mutation.kind !== "rule_update" && mutation.kind !== "rule_create") continue;
    if (result === undefined || result.pendingWith || result.status !== "confirmed") continue;
    if (mutation.kind === "rule_update") {
      const restoration = record.ruleInverses.find(
        (m: EngineMutation): m is Extract<EngineMutation, { kind: "rule_update" }> =>
          m.kind === "rule_update" && m.ruleId === mutation.ruleId,
      );
      if (restoration === undefined) continue;
      back.push({ ...restoration, release: swapRelease(mutation.release, restoration.release) });
      continue;
    }
    const entityId = result.entityId;
    if (result.ruleCreated === true && typeof entityId === "string" && entityId !== "") {
      // The server proved it minted this row: take that row back, and nothing else.
      back.push({ kind: "rule_delete", ruleId: entityId });
      continue;
    }
    const prior = entityId === undefined ? undefined : prePressRules.find((r) => r.id === entityId);
    if (prior === undefined) {
      // A creation the wire answered as existing, with no prior row of that id to restore: omit it.
      skip();
      continue;
    }
    back.push({
      kind: "rule_update",
      ruleId: entityId!,
      destination: prior.destination,
      applyRetro: false,
      keepProvenance: true,
      ...(!prior.enabled ? { enabled: false } : {}),
      ...(prior.provenance === "manual" ? {} : { restoreProvenance: prior.provenance }),
    });
  }
  return back;
};

/**
 * WHETHER A NEWER DECISION STANDS over what this press wrote: its rule now files elsewhere, is off, names another
 * match, or was deleted. That decision owns the sender, and nothing of this press is taken back there, neither rule nor letters. A row
 * this device does not know yet is the one the answer named.
 */
const decidedSince = (deps: GroupUndoDeps, entry: Entry): boolean =>
  (entry.mutations ?? []).some((mutation, index) => {
    const result = entry.results?.[index];
    if (mutation.kind !== "rule_update" && mutation.kind !== "rule_create") return false;
    if (result === undefined || result.pendingWith || result.status !== "confirmed") return false;
    const id = mutation.kind === "rule_update" ? mutation.ruleId : result.entityId;
    const now = id === undefined ? undefined : deps.ruleNow(id);
    if (now === undefined) return id !== undefined && deps.ruleDeleted(id);
    return (
      !now.enabled ||
      (mutation.destination !== undefined &&
        canonicalDestination(now.destination) !== canonicalDestination(mutation.destination)) ||
      (mutation.kind === "rule_create" && (now.kind !== mutation.ruleKind || now.match !== mutation.match))
    );
  });

/**
 * THE PIN comes back only where something of this sender really came back, and only once: a
 * refusal or a wait was already re-pinned when its answer landed, and a re-pinned sender is
 * never listed twice.
 *
 * ONE GAP IS LEFT KNOWN, in words: an inverse the wire refuses stale AFTER this build still
 * leaves the pin back with nothing of the sender returned — whether an inverse stands is learned
 * only in the dispatch tally, and the builder is handed no answer per inverse; that tally is the
 * line that would have to carry it.
 */
const restorePin = (deps: GroupUndoDeps, record: KeptReleaseRecord, cameBack: boolean): void => {
  const pin = record.pin;
  if (pin === null || !cameBack) return;
  if (deps.pinned(pin.sender.id)) return;
  deps.pin(pin.sender, pin.at);
};

/**
 * THE WAY BACK OF ONE RECORD, read off its press's ending. A direct send (the release verb out
 * of the pile) owes the record's own computed way back. A superseded press is excluded WHOLE — a
 * newer decision stands for its sender — and says the group cannot claim all back. A sent press
 * is reversed from the writes that ACTUALLY went and their answers. A cancelled press, or one the
 * Undo could not take, owes no rule way back (nothing was sent); its moves' way back is owed.
 */
const reversalsOf = (
  deps: GroupUndoDeps,
  entries: ReadonlyMap<string, Entry>,
  record: KeptReleaseRecord,
  back: EngineMutation[],
  skip: () => void,
): void => {
  const hold = record.held;
  if (hold === null) {
    back.push(...record.ruleInverses);
    back.push(...record.inverses);
    restorePin(deps, record, record.inverses.length > 0 || record.ruleInverses.length > 0);
    return;
  }
  const entry = entries.get(hold.id);
  const state = entry?.state ?? "unknown";
  if (state === "superseded") {
    skip();
    return;
  }
  if (state === "sent" && entry) {
    if (decidedSince(deps, entry)) {
      skip();
      return;
    }
    const reversed = pairSent(deps.prePressRules, entry, record, skip);
    back.push(...reversed);
    back.push(...record.inverses);
    restorePin(deps, record, reversed.length > 0 || record.inverses.length > 0);
    return;
  }
  // A failed cancel proves nothing, so it is not reversed here either — only the moves come back.
  back.push(...record.inverses);
  restorePin(deps, record, state === "cancelled" || record.inverses.length > 0);
};

export const createGroupUndo = (deps: GroupUndoDeps): GroupUndo => {
  const entries = new Map<string, Entry>();
  let skipped = false;

  const entryFor = (id: string, address: string, kind: Entry["kind"]): Entry => {
    const existing = entries.get(id);
    if (existing) return existing;
    const entry: Entry = { id, address, kind, state: "opening" };
    entries.set(id, entry);
    return entry;
  };

  const register = (press: { id: string; address: string }): PressObserver => {
    const entry = entryFor(press.id, press.address, "window");
    return {
      onSend: (mutations, answers) => {
        // A replacement or an undo already ended this press: its writes are not this group's to reverse.
        if (entry.state === "superseded" || entry.state === "cancelled") return;
        entry.state = "sent";
        entry.mutations = mutations;
        entry.answers = answers;
      },
      onSuperseded: () => {
        entry.state = "superseded";
      },
      held: (isHeld) => {
        // A send captured synchronously inside open already told the ending; do not overwrite it.
        if (entry.state === "sent") return;
        entry.state = isHeld ? "held" : "lost";
      },
      cancelled: (took) => {
        if (took) entry.state = "cancelled";
      },
    };
  };

  const adopt = (record: KeptReleaseRecord): void => {
    const hold = record.held;
    if (hold === null || hold.kind === "window") return;
    const entry = entryFor(hold.id, record.sender.from.address, hold.kind);
    if (hold.kind === "decision") entry.token = deps.pendingOf(hold.id);
    // It stands from here on: the report's moment starts its clock again, as it does a held window's.
    if (entry.state === "opening") entry.state = "held";
  };

  const cancelAll = (): boolean => {
    let took = false;
    let stateMoved = false;
    for (const entry of entries.values()) {
      if (entry.state === "cancelled") {
        // A success is cached: a second Undo reads the same answer, and the press is not re-taken.
        took = true;
        continue;
      }
      if (entry.state === "sent" || entry.state === "superseded" || entry.state === "lost") continue;
      let one = false;
      if (entry.kind === "window") one = deps.window.cancel(entry.address, entry.id);
      else if (entry.kind === "decision" && entry.token !== undefined)
        one = deps.cancelDecision(entry.id, entry.token);
      else if (entry.kind === "override") one = deps.deleteOverride(entry.id);
      if (one) {
        entry.state = "cancelled";
        took = true;
        if (entry.kind !== "window") stateMoved = true;
      }
    }
    if (stateMoved) deps.bump();
    return took;
  };

  const rearm = (): void => {
    for (const entry of entries.values()) {
      if (entry.state !== "held") continue;
      if (entry.kind === "window") deps.window.restart(entry.address, entry.id);
      else if (entry.kind === "decision" && entry.token !== undefined)
        deps.rearmDecision(entry.id, entry.token);
    }
  };

  const buildInverses = (records: readonly KeptReleaseRecord[]): EngineMutation[] => {
    const back: EngineMutation[] = [];
    for (const record of records) {
      reversalsOf(deps, entries, record, back, () => {
        skipped = true;
      });
    }
    return back;
  };

  const settled = async (): Promise<boolean> => {
    const waiting = [...entries.values()].filter(
      (entry) => entry.state === "sent" && entry.answers !== undefined && entry.results === undefined,
    );
    await Promise.all(waiting.map(async (entry) => (entry.results = await entry.answers!)));
    return true;
  };

  return {
    register,
    adopt,
    cancelAll,
    rearm,
    buildInverses,
    settled,
    hasSkipped: () => skipped,
  };
};

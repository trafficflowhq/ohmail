/**
 * MOVE, TO A PLACE THE ROUTER OWNS, and all five of Move's destinations are.
 *
 * News is not a folder mail sits in: the partition PRESENTS a message at the place the sender's rule names, so a
 * newsletter shown there is physically in the inbox. So a Move writes the ROUTING, the fact that decides the place,
 * and the row moves with it. Plan and sentence are the Screener's own (`sender-screening.ts`).
 *
 * One plan for both arms: the single row passes the one id it was pressed on, the selection passes one sender's
 * picked ids. A second spelling of "move to a place" is how the row that moves and the rule that is written come to
 * be about different people.
 */
import type { EngineMessage, EngineMutation, OhmailView } from "@ohmail/wire";
import {
  FOLDER_OF_VIEW,
  PRESS_THREW,
  UNDO_CLASS,
  inverseMutations,
  type PressVerdict,
} from "@ohmail/client-engine";
import { filingVerdict, markReported, moveRetry } from "../engine/filing-report.js";
import { PLACE_LABEL } from "../text/format.js";
import { displayAddress } from "../text/idn.js";
import {
  isOwnSubject,
  planScreeningChange,
  senderScreening,
  splitRoutingPlan,
  type PressMove,
  type ScreeningDest,
  type ScreeningPlan,
} from "./sender-screening.js";
import { planOver, withRow, withRows, type MoveContext } from "./verb-context.js";
import { reportFiling, type Confirmation, type ReportContext } from "./move-report.js";
import { showIfPending } from "./undo-door.js";
import { UNDO_MS } from "./undo-window.js";

/**
 * What a Move press IS, in one shape: the plan, the name the sentence uses, the address the window's journal keeps,
 * and the rows the press named.
 */
export interface RoutingPressPlan {
  plan: ScreeningPlan;
  /** The moves of the rows the press named, beside the plan, which carries none. */
  moves: PressMove[];
  who: string;
  address: string;
  named: string[];
}

/** ONE SENDER'S ROUTING, NARROWED TO THE MESSAGES THIS PRESS NAMED: the plan both Move arms dispatch. */
export function planMoveToPlace(
  cx: MoveContext,
  seedId: string,
  view: OhmailView,
  only: ReadonlySet<string>,
  seed?: EngineMessage,
  gate: "decide" | "leave" = "decide",
): RoutingPressPlan | null {
  /* The verb reader (a History or Search row the mirror does not hold is planned like any other) and the pressed
     row itself, which a reading column can hold past its page. */
  const base = withRows(cx.engine.verbRead(), cx.surfaceById);
  const read = seed ? withRow(base, seed) : base;
  const selectedRows = () =>
    [...only]
      .map((id) => read.get<EngineMessage>("message", id))
      .filter((msg): msg is EngineMessage => msg != null);
  const selected = gate === "leave" ? selectedRows() : undefined;
  const sender = senderScreening(
    read,
    seedId,
    undefined,
    undefined,
    planOver(cx, read),
    selected && { messages: selected },
  );
  if (!sender) return null;
  /* SENDER SCOPE AND NO RETRO: the press is about these messages, not a domain, and nobody asked the server to walk
     the backlog. OUR OWN LETTER TEACHES NOTHING: a rule about our own address is refused at the door and decides
     none of our mail, so it moves with no rule. */
  const own = isOwnSubject(read, seedId, undefined, cx.ownAddresses);
  const planned = planScreeningChange(sender, view as ScreeningDest, "sender", !own, false, gate);
  /* AND IT MOVES THE MESSAGE IT WAS PRESSED ON, not the sender's whole visible backlog: the rule half is kept whole,
     because that IS the routing, and the Screener's decision too, because it re-files the mail it holds itself. */
  const kept = new Set<EngineMutation>([
    ...planned.ruleMutations,
    ...planned.mutations.filter((x) => x.kind === "screener_decide"),
  ]);
  /* THE NAMED MESSAGES ARE MOVED, whatever the plan's own past-mail half decided: with the move as the instruction
     there is no switch to gate on. Only the ids this press names, never the sender's visible backlog. */
  const wanted = FOLDER_OF_VIEW[view];
  const decided = !own && planned.mutations.some((x) => x.kind === "screener_decide");
  const named: PressMove[] = decided
    ? []
    : (selected ?? selectedRows())
        .filter((msg) => wanted != null && msg.folder !== wanted)
        .map((msg) => ({ kind: "move", messageId: msg.id, folder: wanted! }));
  const mutations = planned.mutations.filter((x) => kept.has(x));
  /* The decide re-files the mail it holds itself, so its own count is the plan's to state; otherwise it is what
     this press actually names. */
  const moved = decided ? planned.moved : named.length;
  /* The NAME on the row, and the address only when the row carries no name. */
  const who = sender.name && sender.name.trim() ? sender.name.trim() : displayAddress(sender.address);
  /* Ours decides nothing, our own mail held at the gate included: no rule, no decision. */
  const plan: ScreeningPlan = own
    ? {
        ...planned,
        mutations: [],
        ruleMutations: [],
        ruleState: "none",
        rule: false,
        ruleScope: null,
        retro: false,
        moved,
      }
    : { ...planned, mutations, moved };
  return { plan, moves: named, who, address: sender.address, named: [...only] };
}

/** Whether a plan's routing half carries a Screener decision: see {@link fileThroughRouting}. */
export const decidesAtGate = (plan: ScreeningPlan): boolean =>
  plan.mutations.some((mu) => mu.kind === "screener_decide");

type HeldFiling = {
  subjects: Map<string, string>;
  lost: boolean;
  requiresMove?: boolean;
  /** The senders whose later mail this press decides too, as the report names them. */
  ruled?: readonly string[];
  /** The rows the person moved, where a row stands for several letters. */
  rows?: number | undefined;
};
type FilingReservation = ReturnType<MoveContext["press"]["reserveUndo"]>;

/**
 * WHAT THE ANSWERS REVERSE, and which ids the routing window keeps showing while they do: the press's
 * own walk read once per settling, over the mirror as it stood BEFORE the press.
 */
function reverseOf(
  outcomes: PressVerdict[],
  mail: readonly PressMove[],
  inverses: readonly EngineMutation[][],
  routing: Pick<MoveContext["press"]["routing"], "retainMessages">,
  subjects: ReadonlyMap<string, string>,
): { outcomes: PressVerdict[]; reverse: EngineMutation[] } {
  const reversibleIds = new Set<string>();
  const reverse = outcomes.flatMap((out, i) => {
    if (out.kind !== "applied" && !(out.kind === "queued" && out.wait === "retry")) return [];
    reversibleIds.add(mail[i]!.messageId);
    return inverses[i]!;
  });
  for (const [subject, id] of subjects) routing.retainMessages(subject, id, reversibleIds);
  return { outcomes, reverse };
}

function routingUndo(
  cx: ReportContext,
  subjects: ReadonlyMap<string, string>,
  undone: string | (() => void),
) {
  if (UNDO_CLASS.routing_plan !== "window" || subjects.size === 0) return undefined;
  return {
    cancel: () => [...subjects].map(([subject, id]) => cx.press.routing.undo(subject, id)).some(Boolean),
    undone,
  };
}

/**
 * ONE ROUTING PRESS: TWO HALVES AND ONE SENTENCE, and every Move arm comes through here. The MAIL moves now through
 * the ordinary filing dispatch, with the engine's own reversal read off the mirror BEFORE it is sent. The ROUTING is
 * HELD for the undo window (`routing-undo.ts`), one intent per SENDER, so a selection spanning six is six intents and
 * ONE report whose Undo takes back all of it.
 *
 * A PLAN CARRYING A SCREENER DECISION NEVER REACHES HERE: the Screener hides a decided sender from its queue through
 * its OWN pending state, so a decision held here would leave that sender pressable at the gate for the length of the
 * window. The callers split those off onto the path they have always taken, with no Undo.
 */
export function fileThroughRouting(
  cx: MoveContext,
  input: {
    plans: readonly RoutingPressPlan[];
    view: OhmailView;
    /** The rows the press was made on: what its report counts. */
    rows?: number | undefined;
  } & ({ confirmed: Confirmation } | { extraMoves: readonly PressMove[] }),
): void {
  const { engine } = cx;
  const { fileAndRefresh, reserveUndo, routing } = cx.press;
  const place = PLACE_LABEL[input.view] ?? input.view;
  const groups = input.plans.map((planned) => ({
    note: { sender: planned.who, place, count: 0 },
    planned,
    split: splitRoutingPlan(planned.plan, planned.moves),
  }));
  const mail = groups.flatMap(({ split }) => split.mail);
  if ("extraMoves" in input) mail.push(...input.extraMoves);
  const pre = engine.verbRead();
  const inverses = mail.map((mu) => inverseMutations(pre, mu));
  const reservation = reserveUndo();
  const confirmed = "confirmed" in input ? input.confirmed : undefined;
  const { retry, onSettled } = moveRetry(!!confirmed && mail.length === 1);
  const deadline = Date.now() + UNDO_MS;
  const send = (mu: PressMove) =>
    fileAndRefresh(engine.mutate(mu, { onSettled })).then(filingVerdict, () => PRESS_THREW);
  // A later rule correction can only count moves the server accepted for this sender.
  const answers = groups.flatMap(({ split, note }) =>
    split.mail.map(async (mu) => {
      const answer = await send(mu);
      if (answer.kind === "applied") note.count++;
      else if (retry && answer.kind === "queued" && answer.wait === "retry") {
        void retry.then((final) => {
          if (final.kind === "applied") note.count++;
        });
      }
      return answer;
    }),
  );
  if ("extraMoves" in input) answers.push(...input.extraMoves.map(send));

  // Pagehide and the journal must already own the rule change while the filing replies are in flight.
  const ruled = groups.filter(({ planned }) => planned.plan.rule).map(({ planned }) => planned.who);
  const held: HeldFiling = { subjects: new Map(), lost: false, ruled, rows: input.rows };
  for (const { planned, split, note } of groups) {
    if (split.routing.length === 0) continue;
    const id = crypto.randomUUID();
    const opened = routing.hold({
      id,
      seedId: planned.named[0] ?? "",
      address: planned.address,
      dest: input.view as ScreeningDest,
      messageIds: planned.named,
      note,
    });
    if (opened.held) held.subjects.set(routing.subjectOf(planned.address), id);
    else held.lost = true;
  }
  reportMove(cx, {
    confirmed,
    retry,
    view: input.view,
    undone: cx.t(ruled.length > 0 ? "ohbox.toastUndoneMove" : "ohbox.toastUndoneWhat", { what: place }),
    mail,
    inverses,
    answers,
    held,
    reservation,
    deadline,
  });
}

export function reportMove(
  cx: ReportContext,
  filing: {
    confirmed: Confirmation | undefined;
    retry: Promise<PressVerdict> | undefined;
    view: OhmailView;
    undone: string | (() => void);
    mail: readonly PressMove[];
    inverses: readonly EngineMutation[][];
    answers: readonly Promise<PressVerdict>[];
    held: HeldFiling;
    reservation: FilingReservation;
    deadline: number;
  },
): void {
  const { confirmed, retry, view, undone, mail, inverses, answers, held, reservation, deadline } = filing;
  const { toastWithUndo, routing } = cx.press;
  const ruleUndo = routingUndo(cx, held.subjects, undone);
  const pending = new AbortController();
  const abort = () => pending.abort();
  reservation?.signal.addEventListener("abort", abort, { once: true, signal: pending.signal });
  let taken = false;
  /** Armed with the routing journal: `z` can ask this offer while its answer is on the way. */
  let armed = false;
  const resultOf = (outcomes: PressVerdict[]) => reverseOf(outcomes, mail, inverses, routing, held.subjects);
  const settled = Promise.all(answers).then(resultOf);

  if (
    reservation &&
    !held.lost &&
    mail.length > 0 &&
    (ruleUndo || inverses.some((undo) => undo.length > 0))
  ) {
    // Arm Undo with the routing journal. Only the visible progress notice waits.
    let reverse: EngineMutation[] = [];
    toastWithUndo(
      cx.t(confirmed ? "ohbox.toastMoving" : "ohbox.toastBulkMoving"),
      () => reverse,
      ruleUndo,
      reservation.claim,
      {
        engine: cx.engine,
        signal: reservation.signal,
        offerSignal: pending.signal,
        progress: true,
        deadline,
        ready: () => {
          taken = true;
          reservation.signal.removeEventListener("abort", abort);
          return settled.then((result) => {
            reverse = result.reverse;
            return true;
          });
        },
      },
    );
    armed = true;
  } else if (confirmed && mail.length) {
    showIfPending(pending.signal, () => cx.toast(cx.t("ohbox.toastMoving"), { signal: pending.signal }));
  }

  /* The press is answered with no Undo of its own: what was offered while it waited goes with it. */
  const close = () => {
    pending.abort();
    reservation?.drop();
  };
  const report = ({ outcomes, reverse }: ReturnType<typeof resultOf>, retrying = false) => {
    if (taken || reservation?.signal.aborted) return;
    if (outcomes.length > 0 && outcomes.every((out) => out.kind === "silent")) return close();
    const refused = held.requiresMove && outcomes[0]?.kind === "refused" ? outcomes[0] : null;
    const { sentence, line } = reportFiling(
      cx,
      view,
      outcomes,
      !refused && (held.subjects.size > 0 || held.lost),
      confirmed,
      held.ruled,
      held.rows,
    );
    markReported(cx.engine, outcomes);
    const lined = line === undefined ? {} : { line };
    const nothingLeft =
      refused !== null && (held.lost || !refused.refusal?.status || refused.refusal.status === 404);
    /* z already asked for this move: its own offer stands, reads the settled answer in `ready` and moves back what
       stood. A refusal is said without the line about the rule, which `z` cut too. */
    if (armed && reservation?.claim.asked && !held.lost && (!nothingLeft || ruleUndo)) {
      if (outcomes.some((out) => out.kind === "refused")) cx.toast(sentence);
      return;
    }
    if (!nothingLeft && !held.lost && reservation?.ownsOffer() && Date.now() < deadline) {
      // Replace the pending report with the actual results, using the same Undo deadline. Behind a newer act only
      // the step back is kept, so what did not go through is still said.
      if (!reservation.newest() && outcomes.some((out) => out.kind === "refused")) cx.toast(sentence, lined);
      toastWithUndo(sentence, reverse, ruleUndo, reservation.claim, {
        engine: cx.engine,
        signal: reservation.signal,
        deadline,
        offerSignal: retrying ? pending.signal : undefined,
        undoDuringFade: !!confirmed && !!ruleUndo && reverse.length > 0 && !retrying,
        ...lined,
      });
      if (!retrying) pending.abort();
      return;
    }
    close();
    cx.toast(!nothingLeft && held.lost ? `${sentence} ${cx.t("session.noUndoHere")}` : sentence, lined);
  };
  void settled.then((result) => {
    const first = result.outcomes[0];
    if (retry && first?.kind === "queued" && first.wait === "retry") {
      report(result, true);
      void retry.then((final) => {
        if (taken || reservation?.signal.aborted) return;
        const settledRetry = resultOf([final]);
        if (reservation?.ownsOffer()) report(settledRetry);
        else pending.abort();
      });
    } else report(result);
  });
}

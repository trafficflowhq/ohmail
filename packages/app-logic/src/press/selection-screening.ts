/** Screen the senders named by the selected letters. */
import type { EngineMessage, EngineMutation } from "@ohmail/wire";
import { FOLDER_OF_VIEW, cutlineFor, landingOfMoves, oneRowPerKey, pressGained } from "@ohmail/client-engine";
import { readerMoveRefusal } from "../mail-state/mail-state.js";
import { PLACE_LABEL } from "../text/format.js";
import { shellConsentOptions } from "./consent-options.js";
import { screeningShown } from "./press-verdict.js";
import {
  movesAtLanding,
  planScreeningChange,
  senderScreening,
  holdingRules,
  type ScreeningDest,
  type ScreeningPlan,
} from "./sender-screening.js";
import { mailboxesOf, setRead, type VerbContext } from "./verb-context.js";

export interface BulkScreeningPlan {
  senders: number;
  messages: number;
  rules: number;
  blocked: number;
  mutations: EngineMutation[];
  subject: EngineMessage[];
}

export interface BulkAskAgainPlan {
  senders: number;
  messages: number;
  rules: number;
  blocked: number;
  mutations: EngineMutation[];
}

export function askAgainBulkSentence(
  plan: Pick<BulkAskAgainPlan, "senders" | "messages">,
  t: VerbContext["t"],
): string {
  return t("screening.toastBulkAskAgain", { senders: plan.senders, count: plan.messages });
}

const messageInstant = (message: EngineMessage): number | null => {
  const header = message.date === null ? Number.NaN : new Date(message.date).getTime();
  if (Number.isFinite(header)) return header;
  const arrived = message.arrivedAt == null ? Number.NaN : new Date(message.arrivedAt).getTime();
  return Number.isFinite(arrived) ? arrived : null;
};

export function planBulkAskAgain(cx: VerbContext, ids: string[]): BulkAskAgainPlan {
  const read = setRead(cx);
  const cutline = cutlineFor(
    shellConsentOptions(cx.consent, cx.nowAt(), cx.ownAddresses, cx.firstImportDoneAt),
  );
  const seen = new Set<string>();
  const mutations: EngineMutation[] = [];
  let senders = 0;
  let messages = 0;
  let rules = 0;
  let blocked = 0;
  for (const id of ids) {
    const sender = senderScreening(read, id);
    if (!sender || seen.has(sender.key)) continue;
    seen.add(sender.key);
    const subject = sender.scopes.sender;
    if (subject.ruled === null) continue;
    const from = FOLDER_OF_VIEW[subject.ruled];
    const holding = holdingRules(read, sender.address, from);
    if (holding.some((rule) => rule.kind !== "sender")) {
      blocked++;
      continue;
    }
    const own = oneRowPerKey(holding);
    const moveIds = subject.messages
      .filter((message) => {
        const instant = messageInstant(message);
        return (
          message.folder === from &&
          (cx.demo || cutline.allTime || (instant !== null && instant >= cutline.cutoff))
        );
      })
      .map((message) => message.id);
    if (own.length === 0 && moveIds.length === 0) continue;
    senders++;
    rules += own.length;
    messages += moveIds.length;
    mutations.push(
      ...(own.length === 0
        ? [
            {
              kind: "rule_create" as const,
              ruleKind: "sender" as const,
              match: sender.address,
              destination: FOLDER_OF_VIEW.screener,
              applyRetro: false,
            },
          ]
        : own.map((rule) => ({
            kind: "rule_update" as const,
            ruleId: rule.id,
            destination: FOLDER_OF_VIEW.screener,
            applyRetro: false,
          }))),
    );
    mutations.push(
      ...moveIds.map((messageId) => ({
        kind: "move" as const,
        messageId,
        folder: FOLDER_OF_VIEW.screener,
      })),
    );
  }
  return { senders, messages, rules, blocked, mutations };
}

export function askAgainBulk(cx: VerbContext, ids: string[]): boolean {
  const plan = planBulkAskAgain(cx, ids);
  if (plan.mutations.length === 0) {
    cx.toast(cx.t("screening.toastBulkAskAgainNothing"));
    return true;
  }
  void cx.press.mutateSetAndReport(plan.mutations, () => askAgainBulkSentence(plan, cx.t), {
    undoPartial: true,
  });
  return true;
}

/** Count every eligible letter from the selected senders before confirming the move. */
export function planBulkScreening(cx: VerbContext, ids: string[], dest: ScreeningDest): BulkScreeningPlan {
  const seen = new Set<string>();
  const plans: EngineMutation[] = [];
  const subject: EngineMessage[] = [];
  let senders = 0;
  let messages = 0;
  let rules = 0;
  const read = setRead(cx);
  const planned: ScreeningPlan[] = [];
  for (const id of ids) {
    const s = senderScreening(read, id);
    if (!s || seen.has(s.key)) continue;
    seen.add(s.key);
    planned.push(planScreeningChange(s, dest, "sender", false));
    subject.push(...s.scopes.sender.messages);
  }
  /* THE MOVES THE LISTS WILL SHOW AT THE PLACE (`movesAtLanding`), over ONE partition for the whole selection; the
     demo's lists are not partitioned, so every candidate lands there. */
  const wanted = FOLDER_OF_VIEW[dest];
  const landing =
    cx.demo || !wanted
      ? null
      : landingOfMoves(
          read,
          shellConsentOptions(cx.consent, cx.nowAt(), cx.ownAddresses, cx.firstImportDoneAt),
          planned.flatMap((p) => p.outOfPlace),
          wanted,
        );
  const forecast = landing === null ? null : { keep: { landing }, remove: { landing } };
  for (const plan of planned) {
    const moves = movesAtLanding(plan, forecast);
    if (plan.mutations.length === 0 && moves.length === 0) continue;
    senders++;
    messages += plan.moved + moves.length;
    if (plan.rule) rules++;
    plans.push(...plan.mutations, ...moves);
  }
  const blockedMailboxes = new Set(
    (cx.mailboxFacts ?? [])
      .filter((mailbox) => mailbox.syncBlockedSince !== null)
      .map((mailbox) => mailbox.id),
  );
  const byId = new Map(subject.map((message) => [message.id, message]));
  const blocked = cx.demo
    ? 0
    : plans.filter(
        (mutation) =>
          mutation.kind === "move" && blockedMailboxes.has(byId.get(mutation.messageId)?.mailboxId ?? ""),
      ).length;
  return { senders, messages: Math.max(0, messages - blocked), rules, blocked, mutations: plans, subject };
}

/**
 * Commit the screening. SCREENING A SET IS FILING IT, so it answers a reader install the way every other filing verb
 * does: at the press, once, with nothing dispatched and the selection kept (`false`).
 */
export function screenBulk(cx: VerbContext, ids: string[], dest: ScreeningDest): boolean {
  const { engine, t } = cx;
  const refused = readerMoveRefusal(cx.press.rosterRef.current, mailboxesOf(cx, ids), cx.press.refusalCopy);
  if (refused !== null) {
    cx.toast(refused);
    return false;
  }
  const plan = planBulkScreening(cx, ids, dest);
  const moves = plan.mutations.flatMap((mutation) => (mutation.kind === "move" ? [mutation.messageId] : []));
  if (moves.length > 0) {
    const moveRefusal = readerMoveRefusal(
      cx.press.rosterRef.current,
      mailboxesOf(cx, moves),
      cx.press.refusalCopy,
    );
    if (moveRefusal !== null) {
      cx.toast(moveRefusal);
      return false;
    }
  }
  const place = PLACE_LABEL[dest] ?? dest;
  if (plan.mutations.length === 0) {
    cx.toast(t("screening.toastBulkNothing", { place }));
    return true;
  }
  // The count said after is what the lists gained there, read before the press and at the answer.
  const facts = {
    consent: cx.demo ? null : cx.consent,
    now: cx.nowAt(),
    ownAddresses: cx.ownAddresses,
    firstImportDoneAt: cx.firstImportDoneAt,
  };
  const before = screeningShown(engine.verbRead(), plan.subject, dest, facts);
  const gained = () => pressGained(before, screeningShown(engine.verbRead(), plan.subject, dest, facts));
  void cx.press.mutateSetAndReport(
    plan.mutations,
    () =>
      plan.rules > 0
        ? t("screening.toastBulkRuled", { place, senders: plan.senders, count: gained(), rules: plan.rules })
        : t("screening.toastBulkMoved", { place, senders: plan.senders, count: gained() }),
    { undoPartial: plan.rules === 0 },
  );
  return true;
}

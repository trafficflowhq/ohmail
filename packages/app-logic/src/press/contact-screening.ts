import type { EngineMessage, EngineMutation } from "@ohmail/wire";
import { canonicalDestination } from "@trafficflow/core/folder-name";
import {
  consentPartition,
  inverseMutations,
  PRESS_THREW,
  unsubscribeLetterOf,
  pressForecast,
  pressGained,
  ruleMatchKey,
  rulesInPlay,
  rulesList,
  ruleTwins,
  senderKey,
  type ConsentPartition,
  type OhmailEngine,
  type MutationResult,
} from "@ohmail/client-engine";
import { shellConsentOptions, type FirstImports, type ShellConsentFacts } from "./consent-options.js";
import { filingVerdict, moveRetry } from "../engine/filing-report.js";
import { reportMove } from "./move-to-place.js";
import { UNDO_MS } from "./undo-window.js";
import type { ToastFn } from "./report.js";
import {
  dispatchScreeningChange,
  domainOf,
  isOwnSubject,
  movesAtLanding,
  planScreeningChange,
  ruleMatchOf,
  screeningPath,
  screeningToast,
  senderScreening,
  type ScreeningDest,
  type ScreeningPlan,
  type ScreeningScope,
  type ScreeningToastKey,
  type SenderScreening,
} from "./sender-screening.js";
import { retroOf, screeningReadBack, screeningShown, verdictSentence } from "./press-verdict.js";
import { browserOffline, queuedWaitOf } from "./queued-sentence.js";
import { offerScreenMoves, reportSender } from "./routing-undo.js";
import type { ShellDispatch } from "./shell-dispatch.js";
import type { Translator } from "../text/translator.js";
import { displayDomain } from "../text/idn.js";

interface ContactRead {
  engine: OhmailEngine;
  press: ShellDispatch;
  seedId: string;
  address: string;
  ownAddresses: readonly string[];
  consent: ShellConsentFacts | null;
  firstImports?: FirstImports;
  demo: boolean;
  /**
   * The places the frame's lists are drawn with (`usePartition`), where a reader only shows the sender's place:
   * a second whole-mirror partition on every opened letter was what kept the reader from painting.
   */
  places?: ConsentPartition["placeOf"];
}

function readContact(input: ContactRead) {
  const { engine, press, seedId, address, ownAddresses, consent, firstImports, demo } = input;
  const reader = engine.verbRead();
  const seed = reader.get<EngineMessage>("message", seedId);
  if (!seed) return null;
  const key = senderKey(address);
  const onSender = senderKey(seed.from.address) === key;
  if (!onSender && ![...seed.to, ...seed.cc].some((person) => senderKey(person.address) === key)) return null;
  if (isOwnSubject(reader, seedId, onSender ? undefined : address, ownAddresses)) return null;
  const now = new Date();
  const options =
    consent && !demo ? shellConsentOptions(consent, now, ownAddresses, firstImports) : { now, ownAddresses };
  const places = consent && !demo ? (input.places ?? consentPartition(reader, options).placeOf) : undefined;
  const rules = press.routing.planOver.current?.(reader);
  const sender = senderScreening(reader, seedId, address, places, rules, { mailbox: "rule-covered" });
  return sender
    ? { reader, sender, placeOf: places, mailboxId: seed.mailboxId, options, rules, now, onSender }
    : null;
}

export function contactScreening(input: ContactRead) {
  const contact = readContact(input);
  if (!contact) return null;
  const { reader, sender, placeOf, mailboxId } = contact;
  return {
    sender,
    mailboxId,
    rulesFor: (scope: ScreeningScope) =>
      rulesInPlay({
        reader,
        placeOf: placeOf ?? new Map(),
        subject: sender.scopes[scope].messages,
        scope,
        match: ruleMatchOf(sender, scope),
      }),
  };
}

interface ContactChoice extends ContactRead {
  dest: ScreeningDest;
  scope: ScreeningScope;
  makeRule: boolean;
  applyRetro: boolean;
  name: string;
  place: string;
  t: Translator;
  toast: ToastFn;
  quick?: {
    sentence: string;
    advance?(): void;
    restore?(): void;
    decide?(id: string, seed: Extract<EngineMutation, { kind: "move" }> | null, verified: string[]): boolean;
  };
}

/** A destination press in the contact card, over the same planner and Undo window as the room's routing verbs. */
export function screenContact(input: ContactChoice): void {
  const { engine, press, seedId, dest, scope, makeRule, applyRetro, name, place, t, toast } = input;
  const read = readContact(input);
  if (!read) return;
  const { reader, sender, options, rules, now, onSender } = read;
  const plan = planScreeningChange(sender, dest, scope, makeRule, applyRetro);
  const decide = plan.mutations.find((mutation) => mutation.kind === "screener_decide");
  const forecast = pressForecast({
    reader,
    options,
    rules,
    now,
    scope,
    subject: sender.scopes[scope].messages,
    match: ruleMatchOf(sender, scope),
    address: sender.address,
    wanted: plan.wanted,
    makeRule,
    applyRetro,
    decide,
    seedId: onSender ? seedId : undefined,
  });
  if (decide && input.quick?.decide) {
    const verified =
      dest === "screened"
        ? sender.scopes.sender.messages
            .filter((m) => {
              const letter = unsubscribeLetterOf(reader, m.id);
              return letter.posture === "one_click" && letter.authVerdict === "pass";
            })
            .map((m) => m.id)
        : [];
    if (input.quick.decide(decide.senderId, forecast.keep.seedMove, verified)) return;
  }
  const moves = movesAtLanding(plan, forecast);
  const note = {
    sender: scope === "domain" ? displayDomain(sender.domain) : name,
    place,
    count: plan.moved + moves.length,
  };
  const left = pressReading(input, sender, onSender, plan);
  const send = (mutation: Parameters<OhmailEngine["mutate"]>[0]) =>
    press.fileAndRefresh(engine.mutate(mutation));
  if (
    screeningPath(sender, scope, makeRule) !== "window" ||
    (!input.quick && (plan.ruleMutations.length === 0 || input.demo))
  ) {
    if (!decide && plan.ruleMutations.length === 0 && moves.length === 0 && !plan.rule) {
      toast(t("screening.toastAlready", note));
      return;
    }
    void dispatchScreeningChange(plan, moves, send, moves.length, decide !== undefined).then((key) => {
      if (input.quick && key === screeningToast(plan, null, moves.length)) {
        toast(input.quick.sentence);
        input.quick.advance?.();
      } else if (key) left.say(key, note);
    });
    return;
  }

  const inverses = moves.map((move) => inverseMutations(reader, move));
  const reservation = input.quick ? press.reserveUndo() : null;
  const id = crypto.randomUUID();
  const deadline = Date.now() + UNDO_MS;
  const { retry, onSettled } = moveRetry(!!input.quick && moves.length === 1);
  const receipts = moves.map((move) =>
    moves.length === 1
      ? press.fileAndRefresh(engine.mutate(move, { key: id, ...(onSettled ? { onSettled } : {}) }))
      : send(move),
  );
  const opened = press.routing.holdScreen({
    id,
    seedId,
    address: sender.address,
    dest,
    note,
    messageIds: moves.map((move) => move.messageId),
    makeRule,
    applyRetro,
    resolution: "keep",
    shown: [],
    moves: receipts,
    ...(moves.length === 1 ? { moveMessageId: moves[0]!.messageId } : {}),
    after: ({ worst, results, moved }) => {
      if (input.quick && moves.length === 1 && !moved) return;
      if (reservation?.signal.aborted || worst === null || worst === "superseded") return;
      if (worst === "confirmed") {
        if (!input.quick) left.whenFiled(screeningToast(plan, worst, moves.length), note);
        return;
      }
      const key = screeningToast(plan, worst, moves.length, queuedWaitOf(results, browserOffline()));
      toast(t(`screening.${key}`, { ...note, count: moved }));
    },
  });
  if (!input.quick) {
    const existing = plan.ruleState === "already" && !plan.claimed;
    offerContactMoves(input, sender.address, id, receipts, inverses, existing, opened.held);
    return;
  }
  const quick = input.quick;
  const subjects = new Map<string, string>();
  if (opened.held) subjects.set(press.routing.subjectOf(sender.address), id);
  reportMove(input, {
    confirmed: () => quick.sentence,
    retry,
    view: dest,
    undone: quick.restore ?? (() => {}),
    mail: moves,
    inverses,
    answers: receipts.map((receipt) => receipt.then(filingVerdict, () => PRESS_THREW)),
    held: { subjects, lost: !opened.held, requiresMove: moves.length === 1 },
    reservation,
    deadline,
  });
  quick.advance?.();
}

/** The sentences of a press that is not written yet, or was refused: nothing is claimed for the mail already here. */
const NOT_WRITTEN: ReadonlySet<ScreeningToastKey> = new Set([
  "toastRuleQueued",
  "toastRuleFailing",
  "toastRuleUnsent",
  "toastRuleFailed",
  "toastRuleOrganizer",
  "toastDecideRefused",
  "toastOwnAddress",
]);

/**
 * WHAT A PRESS SAYS IS READ BACK FROM THE LISTS: the letters shown at the place now and not before it, never the
 * number asked for. The mail already here is filed by the rule's own pass, later. Until that is done the sentence is
 * that older mail is being checked; then it is the number that came, or what stayed and why. Future mail is promised
 * only where every letter of the press lies at the place, so where no other rule files that mail elsewhere.
 */
function pressReading(input: ContactChoice, sender: SenderScreening, onSender: boolean, plan: ScreeningPlan) {
  const { engine, press, consent, demo, ownAddresses, firstImports, seedId, address, scope, dest, t, toast } =
    input;
  type Note = { sender: string; place: string; count: number };
  const facts =
    consent && !demo
      ? () => ({
          consent,
          now: new Date(),
          ownAddresses,
          ...(firstImports ? { firstImportDoneAt: firstImports } : {}),
        })
      : null;
  const subject = sender.scopes[scope].messages;
  const shown = () => (facts ? screeningShown(engine.verbRead(), subject, dest, facts()) : []);
  const before = shown();
  const told = (note: Note) => (facts ? { ...note, count: pressGained(before, shown()) } : note);
  const stayed = (applying: boolean) =>
    facts &&
    screeningReadBack(
      engine.verbRead(),
      seedId,
      onSender ? undefined : address,
      dest,
      scope,
      { ...facts(), retro: applying },
      { mailbox: "rule-covered" },
    )?.verdict;
  /** The rules now standing for the press: its subject's, and at a whole domain the pressed address's own. */
  const standing = () => {
    const rules = rulesList(engine.verbRead());
    return [
      ...ruleTwins(rules, scope, ruleMatchOf(sender, scope)),
      ...(scope === "domain" ? ruleTwins(rules, "sender", sender.key) : []),
    ].map((rule) => rule.id);
  };
  /** A rule of somebody inside the press still files their next letter elsewhere. */
  const elsewhere = () =>
    rulesList(engine.verbRead()).some(
      (rule) =>
        rule.enabled &&
        rule.kind === "sender" &&
        (scope === "domain"
          ? domainOf(ruleMatchKey(rule.match)) === sender.domain
          : ruleMatchKey(rule.match) === sender.key) &&
        canonicalDestination(rule.destination) !== canonicalDestination(plan.wanted),
    );
  const last = (key: ScreeningToastKey, note: Note, said?: number) => {
    const verdict = stayed(false);
    const now = told(note);
    if (verdict && verdict.key !== "none")
      toast(verdictSentence((k, values) => t(`screening.${k}`, values), verdict, note.sender, note.place));
    else if (now.count !== said) toast(t(`screening.${elsewhere() ? "verdictAll" : key}`, now));
  };
  const watch = (done: () => void): boolean => {
    const ruleIds = standing();
    if (retroOf(engine.verbRead(), ruleIds) !== "applying") return false;
    press.pressWatch.watch({ ruleIds, done: (state) => state === "done" && done() });
    return true;
  };
  return {
    /** The sentence at the answer, and the last one once the pass is through. */
    say(key: ScreeningToastKey, note: Note) {
      if (!facts || !plan.retro || NOT_WRITTEN.has(key)) return toast(t(`screening.${key}`, told(note)));
      if (!watch(() => last(key, note)) && stayed(true)?.key !== "applying") return last(key, note);
      const now = told(note);
      toast(t(`screening.${now.count > 0 ? "toastCheckingOlder" : "verdictApplyingRest"}`, now));
    },
    /** After an offer that already said its own number: a word only where the pass came to another one. */
    whenFiled(key: ScreeningToastKey, note: Note) {
      if (facts && plan.retro) watch(() => last(key, note, note.count));
    },
  };
}

function offerContactMoves(
  input: ContactChoice,
  address: string,
  id: string,
  receipts: Promise<MutationResult>[],
  inverses: EngineMutation[][],
  existing: boolean,
  held: boolean,
) {
  const { press, engine, name, place, t, toast, makeRule } = input;
  const short = { sender: reportSender(name), place };
  offerScreenMoves(
    press,
    engine,
    address,
    id,
    receipts,
    inverses,
    (count, pending, queued) => {
      if (pending) return t("screening.toastMovePending", { ...short, count, pending });
      if (queued) return t("screening.toastMoveWaiting", { ...short, count, queued });
      if (count && count < receipts.length)
        return t("screening.toastMovePartial", { ...short, count, failed: receipts.length - count });
      if (!makeRule) return t("screening.toastMoved", { ...short, count });
      return existing
        ? t("screening.toastAlreadyRuledRetro", { ...short, count })
        : t("screening.toastPressRuled", { ...short, count });
    },
    t("screening.toastRoutingUndone"),
    held ? undefined : (line) => toast(`${line} ${t("session.noUndoHere")}`),
  );
}

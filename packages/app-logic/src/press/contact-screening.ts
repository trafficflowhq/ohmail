import type { EngineMessage, EngineMutation } from "@ohmail/wire";
import {
  consentPartition,
  inverseMutations,
  pressVerdict,
  unsubscribeLetterOf,
  pressForecast,
  rulesInPlay,
  senderKey,
  type ConsentPartition,
  type OhmailEngine,
  type MutationResult,
} from "@ohmail/client-engine";
import { shellConsentOptions, type FirstImports, type ShellConsentFacts } from "./consent-options.js";
import type { ToastFn } from "./report.js";
import {
  dispatchScreeningChange,
  isOwnSubject,
  movesAtLanding,
  planScreeningChange,
  ruleMatchOf,
  screeningPath,
  screeningToast,
  senderScreening,
  type ScreeningDest,
  type ScreeningScope,
} from "./sender-screening.js";
import { browserOffline, queuedWaitOf } from "./queued-sentence.js";
import { offerScreenMoves, reportSender } from "./routing-undo.js";
import type { ShellDispatch } from "./shell-dispatch.js";
import type { Translator } from "../text/translator.js";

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
  const note = { sender: name, place, count: plan.moved + moves.length };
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
      } else if (key) toast(t(`screening.${key}`, note));
    });
    return;
  }

  const inverses = moves.map((move) => inverseMutations(reader, move));
  const reservation = input.quick ? press.reserveUndo() : null;
  const id = crypto.randomUUID();
  const receipts = moves.map(send);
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
    after: ({ worst, results, moved }) => {
      if (reservation?.signal.aborted || worst === null || worst === "confirmed" || worst === "superseded")
        return;
      const key = screeningToast(plan, worst, moves.length, queuedWaitOf(results, browserOffline()));
      toast(t(`screening.${key}`, { ...note, count: moved }));
    },
  });
  if (!input.quick) {
    const existing = plan.ruleState === "already" && !plan.claimed;
    offerContactMoves(input, sender.address, id, receipts, inverses, existing, opened.held);
    return;
  }
  const sentence = input.quick.sentence;
  if (opened.held) {
    const cancel = {
      cancel: () => press.routing.undo(press.routing.subjectOf(sender.address), id),
      undone: input.quick.restore ?? (() => {}),
    };
    if (reservation) {
      const undo = settledMoves(receipts, inverses, moves, reservation.signal, (retained) =>
        press.routing.retainMessages(press.routing.subjectOf(sender.address), id, retained),
      );
      press.toastWithUndo(sentence, undo.reverse, cancel, reservation.claim, {
        engine,
        signal: reservation.signal,
        ready: () => undo.settled,
      });
    } else press.toastWithUndo(sentence, inverses.flat(), cancel);
  } else {
    reservation?.drop();
    toast(`${sentence} ${t("session.noUndoHere")}`);
  }
  input.quick?.advance?.();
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

function settledMoves(
  receipts: Promise<MutationResult>[],
  inverses: EngineMutation[][],
  moves: readonly { messageId: string }[],
  signal: AbortSignal,
  retain: (ids: Set<string>) => void,
) {
  let reverse: EngineMutation[] = [];
  const settled = Promise.allSettled(receipts).then((results) => {
    if (signal.aborted) return false;
    const retained = new Set<string>();
    reverse = results.flatMap((answer, index) => {
      if (answer.status !== "fulfilled") return [];
      const outcome = pressVerdict(answer.value);
      if (outcome.kind !== "applied" && !(outcome.kind === "queued" && outcome.wait === "retry")) return [];
      retained.add(moves[index]!.messageId);
      return inverses[index]!;
    });
    retain(retained);
    return true;
  });
  return { settled, reverse: () => reverse };
}

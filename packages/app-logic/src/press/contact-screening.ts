import type { EngineMessage, EngineMutation, Folder, RuleEntity } from "@ohmail/wire";
import { canonicalDestination } from "@trafficflow/core/folder-name";
import {
  consentPartition,
  FOLDER_OF_VIEW,
  inverseOfPress,
  PRESS_THREW,
  PRESS_VISIBLE_ROWS,
  SCREEN_SHOWN_MAX,
  ruleFingerprint,
  ruleMatchKey,
  unsubscribeLetterOf,
  pressForecast,
  rulesInPlay,
  senderKey,
  type ConsentPartition,
  type OhmailEngine,
  type MutationResult,
  type PressResolution,
} from "@ohmail/client-engine";
import { shellConsentOptions, type FirstImports, type ShellConsentFacts } from "./consent-options.js";
import { filingVerdict, moveRetry } from "../engine/filing-report.js";
import { reportMove } from "./move-to-place.js";
import { UNDO_MS } from "./undo-window.js";
import type { ToastFn } from "./report.js";
import {
  dispatchScreeningChange,
  headerRecipients,
  isOwnSubject,
  movesAtLanding,
  planScreeningChange,
  resolutionExtras,
  ruleMatchOf,
  screeningPath,
  screeningToast,
  senderScreening,
  withResolution,
  type ScreeningDest,
  type ScreeningScope,
} from "./sender-screening.js";
import { contactMoving, othersCount } from "./contact-moving.js";
import { pressReading } from "./press-reading.js";
import { browserOffline, queuedWaitOf } from "./queued-sentence.js";
import { offerScreenMoves, reportSender, type PressedSubject } from "./routing-undo.js";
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
  if (!onSender && !headerRecipients(seed).some((person) => senderKey(person.address) === key)) return null;
  if (isOwnSubject(reader, seedId, onSender ? undefined : address, ownAddresses)) return null;
  const now = new Date();
  const options =
    consent && !demo ? shellConsentOptions(consent, now, ownAddresses, firstImports) : { now, ownAddresses };
  const places = consent && !demo ? (input.places ?? consentPartition(reader, options).placeOf) : undefined;
  const rules = press.routing.planOver.current?.(reader);
  const sender = senderScreening(reader, seedId, address, places, rules, {
    mailbox: "rule-covered",
    ownAddresses,
  });
  return sender
    ? { reader, sender, placeOf: places, mailboxId: seed.mailboxId, options, rules, now, onSender }
    : null;
}

export function contactScreening(input: ContactRead) {
  const contact = readContact(input);
  if (!contact) return null;
  const { reader, sender, placeOf, mailboxId, rules, onSender } = contact;
  return {
    sender,
    mailboxId,
    /** What a press will move with these two answers, before it is made. */
    movingFor: (scope: ScreeningScope, makeRule: boolean, applyRetro: boolean) =>
      contactMoving(reader, sender.scopes[scope], {
        seedId: onSender ? input.seedId : null,
        makeRule,
        applyRetro,
        /* A rule of somebody else at the domain can keep a letter of its own: the count is "up to". */
        ...(scope === "domain" ? { others: othersCount(reader, rules, sender) } : {}),
      }),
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

interface ContactPress extends ContactRead {
  dest: ScreeningDest;
  scope: ScreeningScope;
  makeRule: boolean;
  applyRetro: boolean;
}

export interface ContactChoice extends ContactPress {
  name: string;
  place: string;
  t: Translator;
  toast: ToastFn;
  /** What the person answered to {@link contactQuestion}; absent, the rules it names are kept. */
  answer?: PressResolution;
  /** The Screener's own decision with its Undo, for a sender who waits there; false where it has no such row. */
  decide?(id: string, seed: Extract<EngineMutation, { kind: "move" }> | null): boolean;
  quick?: {
    sentence: string;
    advance?(): void;
    restore?(): void;
    decide?(id: string, seed: Extract<EngineMutation, { kind: "move" }> | null, verified: string[]): boolean;
  };
}

/** A press worked out and not made: the plan, and where the lists would show the letters after it. */
function planContact(input: ContactPress) {
  const read = readContact(input);
  if (!read) return null;
  const { dest, scope, makeRule, applyRetro, seedId } = input;
  const { reader, sender, options, rules, now, onSender, placeOf } = read;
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
  const there = canonicalDestination(FOLDER_OF_VIEW[dest]);
  /** The letters an answer brings to the place that the lists do not show there yet. */
  const coming = (resolution: PressResolution): string[] =>
    forecast[resolution].landing.filter((id) => {
      const at: Folder | null | undefined = placeOf?.has(id)
        ? placeOf.get(id)
        : reader.get<EngineMessage>("message", id)?.folder;
      return at == null || canonicalDestination(at) !== there;
    });
  /** The rules a whole-domain press leaves alone unless the person says otherwise. */
  const others =
    scope === "domain" && plan.rule
      ? forecast.groups.filter((group) => group.cause === "own-rule-inside").map((group) => group.rule)
      : [];
  return { ...read, plan, decide, forecast, coming, others };
}

export interface ContactQuestion {
  /** The rules that file elsewhere: other senders' at the domain, and any on a subject. */
  rules: readonly RuleEntity[];
  senders: number;
  /** How many letters move under each answer. */
  moves: Readonly<Record<PressResolution, number>>;
}

/**
 * WHAT A WHOLE-DOMAIN PRESS ASKS FIRST: other senders there have rules of their own, or a rule is on a subject. The
 * sender whose card it is needs no question, their older rule goes with the press. Null where nothing disagrees.
 */
export function contactQuestion(input: ContactPress): ContactQuestion | null {
  const made = planContact(input);
  if (!made || made.others.length === 0) return null;
  /* THE JOURNAL HOLDS NO CUT LIST: the window keeps at most SCREEN_SHOWN_MAX shown rules whole, and
     an answer past that would be written as a cut of the rules it names. No question is asked, and
     the rules stay — the press goes on with the answer it already has. */
  if (made.others.length > SCREEN_SHOWN_MAX) return null;
  return {
    rules: made.others,
    senders: new Set(made.others.map((rule) => ruleMatchKey(rule.match))).size,
    moves: { keep: made.coming("keep").length, remove: made.coming("remove").length },
  };
}

/** Whether two questions are about the same rules, as they read: another answer is owed where they are not. */
export function sameQuestion(a: ContactQuestion | null, b: ContactQuestion | null): boolean {
  const prints = (q: ContactQuestion | null) => (q?.rules ?? []).map(ruleFingerprint).sort().join("\n");
  return prints(a) === prints(b);
}

/**
 * The letters the lists show at the place at once beside the ones the press files itself: a screenful, while the rule's
 * pass files the rest. A row's quick press shows its own alone.
 */
function shownBeside(
  input: ContactChoice,
  coming: readonly string[],
  moves: ReadonlyArray<{ messageId: string }>,
): { beside: string[]; later: boolean } {
  if (input.quick || input.demo) return { beside: [], later: false };
  const arriving = coming.filter((letter) => !moves.some((move) => move.messageId === letter));
  return { beside: arriving.slice(0, PRESS_VISIBLE_ROWS), later: arriving.length > PRESS_VISIBLE_ROWS };
}

/** A destination press in the contact card, over the same planner and Undo window as the room's routing verbs. */
export function screenContact(input: ContactChoice): void {
  const { engine, press, seedId, dest, scope, makeRule, applyRetro, name, place, t, toast } = input;
  const made = planContact(input);
  if (!made) return;
  const { reader, sender, onSender, decide, forecast, coming, others } = made;
  const resolution = input.answer ?? "keep";
  const extras = resolutionExtras({ resolution, shown: others, forecast });
  const held = screeningPath(sender, scope, makeRule) === "window";
  const plan = held ? made.plan : withResolution(made.plan, extras);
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
  if (decide && plan.ruleMutations.length === 0 && input.decide?.(decide.senderId, forecast.keep.seedMove))
    return;
  const moves = movesAtLanding(plan, forecast, resolution);
  const { beside, later } = shownBeside(input, coming(resolution), moves);
  const note = {
    sender: scope === "domain" ? displayDomain(sender.domain) : name,
    place,
    count: input.quick || input.demo ? plan.moved + moves.length : moves.length + beside.length,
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

  const inverses = moves.map((move) => inverseOfPress(reader, move));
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
    scope,
    /* The card's letters stand at the place while the rule's pass files them; a row's quick press shows its own. */
    messageIds: input.quick ? moves.map((move) => move.messageId) : beside,
    makeRule,
    applyRetro,
    resolution,
    shown: others.map((rule) => ({ id: rule.id, fp: ruleFingerprint(rule) })),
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
    offerContactMoves(input, { address: sender.address, scope }, id, receipts, inverses, {
      sender: note.sender,
      beside: beside.length,
      later,
      existing: plan.ruleState === "already" && !plan.claimed,
      changed: plan.ruleMutations.some((write) => write.kind === "rule_update"),
      held: opened.held,
    });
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

function offerContactMoves(
  input: ContactChoice,
  subject: PressedSubject,
  id: string,
  receipts: Promise<MutationResult>[],
  inverses: EngineMutation[][],
  said: {
    sender: string;
    /** The letters the lists show at the place beside the ones the press files itself. */
    beside: number;
    /** More come than a screen shows: the rule's pass files them after the window. */
    later: boolean;
    existing: boolean;
    changed: boolean;
    held: boolean;
  },
) {
  const { press, engine, place, t, toast, makeRule } = input;
  const short = { sender: reportSender(said.sender), place };
  offerScreenMoves(
    press,
    engine,
    subject,
    id,
    receipts,
    inverses,
    (own, pending, queued) => {
      if (pending) return t("screening.toastMovePending", { ...short, count: own, pending });
      if (queued) return t("screening.toastMoveWaiting", { ...short, count: own, queued });
      if (own && own < receipts.length)
        return t("screening.toastMovePartial", { ...short, count: own, failed: receipts.length - own });
      /* A press whose own letter was refused is not made at all, so nothing else stands at the place either. */
      const count = own === 0 && receipts.length > 0 ? 0 : own + said.beside;
      if (!makeRule) return t("screening.toastMoved", { ...short, count });
      if (said.later && count > 0) return t("screening.toastCheckingOlder", { ...short, count });
      return said.existing
        ? t("screening.toastAlreadyRuledRetro", { ...short, count })
        : t("screening.toastPressRuled", { ...short, count });
    },
    t(said.changed ? "screening.toastRoutingUndoneRules" : "screening.toastRoutingUndone"),
    said.held ? undefined : (line) => toast(`${line} ${t("session.noUndoHere")}`),
  );
}

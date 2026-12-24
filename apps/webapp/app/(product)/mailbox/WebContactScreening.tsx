"use client";

import { useCallback, useState } from "react";
import { useTranslations } from "next-intl";
import { useConsent, usePartition, useScreenerAcknowledgements } from "@ohmail/app-logic/consent";
import { useEngine } from "@ohmail/app-logic/engine/context";
import { useMailState } from "@ohmail/app-logic/mail-state";
import { otherOrganizerOf } from "@ohmail/app-logic/mail-state/mail-state";
import { shellConsentOptions } from "@ohmail/app-logic/press/consent-options";
import { contactMoving, othersCount } from "@ohmail/app-logic/press";
import { offerScreenMoves, reportSender } from "@ohmail/app-logic/press/routing-undo";
import { browserOffline, queuedWaitOf } from "@ohmail/app-logic/press/queued-sentence";
import { moveInBatches, retroOf, screeningReadBack, screeningShown, verdictAction, verdictArgs, verdictKeyOf, writtenRuleIds } from "@ohmail/app-logic/press/press-verdict";
import {
  autoUnsubscribeDoor, dispatchScreeningChange, domainOf, isOwnSubject, movesAtLanding, planScreeningChange,
  resolutionExtras, ruleMatchOf, screeningPath, screeningToast, senderScreening, withResolution,
  type ScreeningDest, type ScreeningMailboxScope, type ScreeningScope, type ScreeningPress,
} from "@ohmail/app-logic/press/sender-screening";
import { useNowAt } from "@ohmail/app-logic/session/day-clock";
import { confirmedSyncEngine, mirrorOwnerOf } from "@ohmail/app-logic/session/sync-scheduler";
import { placeLabel } from "@ohmail/app-logic/text/format";
import { displayAddress, displayDomain } from "@ohmail/app-logic/text/idn";
import { useMailboxWord, usePress, useReport, useScopeHere } from "@ohmail/app/frame";
import type { ContactScreeningProps } from "@ohmail/app/reader";
import { useScreener } from "@ohmail/app/screener";
import {
  FOLDER_OF_VIEW, PRESS_VISIBLE_ROWS, autoUnsubscribeConfirms, consentPartition, cutlineFor, inverseMutations, inverseOfPress, outrankCoveringDomains,
  pressForecast, pressGained, pressRuleId, ruleFingerprint, ruleMatchKey, rulesInPlay, rulesList, senderKey, unsubscribeClaim, unsubscribeLetterOf, unsubscribeMayAsk,
  type PressForecast,
} from "@ohmail/client-engine";
import { cssRect } from "@ohmail/ui/base";
import { isOrganizedFolder } from "@trafficflow/core/destinations";
import type { EngineMessage, EngineMutation } from "@ohmail/wire";
import { usePileNames } from "../../shell/decision-copy";
import { SenderAuditPanel } from "../../screening/SenderAuditPanel";
import { SenderMenu, type SenderMenuState } from "../../components/sender-menu/SenderMenu";
import { useWebSubjectRule } from "./WebScreenerSubjectRule";

function positionOf(person: ContactScreeningProps["person"]): Omit<SenderMenuState, "messageId" | "address"> {
  const rect = cssRect(person.anchor);
  return { x: rect.left, y: rect.bottom, anchorTop: rect.top, anchorBottom: rect.bottom };
}

const successful = new Set(["toastRuled", "toastRetargeted", "toastRuledMoved", "toastRuledFuture", "toastMoved"]);
const termOf = (rule: ScreeningPress["shown"][number] | undefined): string =>
  (rule?.subjectContains ?? rule?.bodyContains ?? "").trim();

const forecastKey = (forecast: PressForecast): string =>
  JSON.stringify(forecast, (_key, value: unknown) => value instanceof Map ? [...value] : value);

const messageInstant = (message: EngineMessage): number | null => {
  const header = message.date === null ? Number.NaN : new Date(message.date).getTime();
  if (Number.isFinite(header)) return header;
  const arrived = message.arrivedAt == null ? Number.NaN : new Date(message.arrivedAt).getTime();
  return Number.isFinite(arrived) ? arrived : null;
};

export function WebContactScreening({ person, onClose, children }: ContactScreeningProps) {
  const t = useTranslations("screening");
  const readerText = useTranslations("reader");
  const sessionText = useTranslations("session");
  const ohbox = useTranslations("ohbox");
  const session = useScopeHere();
  const engine = useEngine();
  const press = usePress();
  const mailboxWord = useMailboxWord();
  const stayedFor = useCallback((ids: readonly string[]) => engine.whyStayed(ids), [engine]);
  const screener = useScreener();
  const { ownAddresses, firstImportDoneAt, consentView } = usePartition();
  const consent = useConsent();
  const unsubscribeAcknowledgements = useScreenerAcknowledgements();
  const { mailboxes, rosterProbed } = useMailState();
  const now = useNowAt();
  const report = useReport();
  const piles = usePileNames();
  const [audit, setAudit] = useState<ScreeningScope | null>(null);
  const [subjectOpen, setSubjectOpen] = useState(false);
  const subjectRule = useWebSubjectRule({
    messageId: person.messageId ?? "",
    senderAddress: person.address,
    eligible: person.onSender === true || person.direct === true || person.slot === `${person.messageId} from`,
    open: subjectOpen,
    onOpen: () => setSubjectOpen(true),
    onClose: () => setSubjectOpen(false),
  }, "letter");

  const mailboxIds = new Set(mailboxes?.filter((box) =>
    box.organizerChecked === true && box.status !== "disabled").map((box) => box.id));
  const mailboxScope: ScreeningMailboxScope = { mailbox: "rule-covered", mailboxIds };
  const ownsEngine = () => session !== null && mirrorOwnerOf(engine) === session && confirmedSyncEngine(engine) === engine;
  const readContact = () => {
    if (!person.messageId || !rosterProbed || !consentView || !ownsEngine()) return null;
    const read = engine.verbRead();
    const message = read.get<EngineMessage>("message", person.messageId);
    if (!message || message.accountId !== session || !mailboxIds.has(message.mailboxId)) return null;
    const address = person.slot === `${message.id} from` ? undefined : person.address;
    const rules = press.routing.planOver.current?.(read);
    const sender = senderScreening(read, message.id, address, consentView.placeOf, rules, { ...mailboxScope, ownAddresses });
    return sender ? { read, message, address, sender, rules, placeOf: consentView.placeOf } : null;
  };
  const contact = readContact();
  if (!contact) return children();
  const { read, message, address, sender, rules } = contact;
  const options = () => shellConsentOptions(consent, now(), ownAddresses, firstImportDoneAt);
  const forecast = (current: NonNullable<ReturnType<typeof readContact>>, dest: ScreeningDest,
    scope: ScreeningScope, makeRule: boolean, applyRetro: boolean) => {
    const plan = planScreeningChange(current.sender, dest, scope, makeRule, applyRetro);
    const decide = plan.mutations.find((mutation) => mutation.kind === "screener_decide");
    return pressForecast({
      reader: current.read,
      ...(current.rules ? { rules: current.rules } : {}),
      options: options(), subject: current.sender.scopes[scope].messages, scope,
      match: ruleMatchOf(current.sender, scope), address: current.sender.address, wanted: FOLDER_OF_VIEW[dest],
      makeRule, applyRetro, now: now(), seedId: current.message.id,
      ...(decide?.kind === "screener_decide" ? { decide } : {}),
    });
  };

  const disclosesUnsubscribe = autoUnsubscribeDoor({
    demo: false, known: consent.known, on: consent.autoUnsubscribe, standalone: consent.standalone,
    confirms: autoUnsubscribeConfirms(mailboxes),
  }).discloses;
  const heldFor = (current: NonNullable<ReturnType<typeof readContact>>, scope: ScreeningScope) =>
    current.sender.scopes[scope].messages.filter((letter) =>
      letter.accountId === session && letter.folder === FOLDER_OF_VIEW.screener
      && (scope === "domain" || letter.id === current.message.id));
  const lettersFor = (current: NonNullable<ReturnType<typeof readContact>>, scope: ScreeningScope) =>
    heldFor(current, scope).map((letter) => unsubscribeLetterOf(current.read, letter.id));
  const recipientsFor = (current: NonNullable<ReturnType<typeof readContact>>, scope: ScreeningScope) => {
    const letters = heldFor(current, scope).filter(({ id }) => unsubscribeMayAsk(unsubscribeLetterOf(current.read, id)));
    return {
      ids: letters.map(({ id }) => id).sort(),
      senders: new Set(letters.map(({ from }) => from.address.trim().toLowerCase())).size,
    };
  };

  const choose = (
    dest: ScreeningDest, scope: ScreeningScope, makeRule: boolean, applyRetro: boolean,
    answer?: ScreeningPress, grantedIds?: readonly string[],
  ) => {
    const current = readContact();
    if (!current || isOwnSubject(current.read, current.message.id, current.address, ownAddresses)) return false;
    const over = current.rules;
    const subject = current.sender.scopes[scope];
    const path = screeningPath(current.sender, scope, makeRule);
    const resolution = answer?.resolution ?? "keep";
    const latest = forecast(current, dest, scope, makeRule, applyRetro);
    if (answer && forecastKey(answer.forecast) !== forecastKey(latest)) return false;
    const base = planScreeningChange(current.sender, dest, scope, makeRule, applyRetro);
    const widened = answer?.widenedFrom;
    const armed = disclosesUnsubscribe && base.unsubscribes;
    const currentIds = armed && (widened || grantedIds) ? recipientsFor(current, scope).ids : [];
    const grantedLetters = grantedIds?.filter((id) => currentIds.includes(id));
    const unsubscribeIds = grantedLetters?.length ? grantedLetters : undefined;
    if (widened) {
      if (forecastKey(widened.forecast) !== forecastKey(forecast(current, dest, "sender", makeRule, applyRetro))) return false;
      const claim = currentIds.length === 0 ? "none" : unsubscribeClaim({ armed, letters: lettersFor(current, scope) });
      if (widened.unsubscribe !== claim || (grantedIds?.length ?? 0) !== currentIds.length
        || (unsubscribeIds?.length ?? 0) !== currentIds.length) return false;
    }
    onClose();
    const extras = resolutionExtras(answer);
    const plan = path === "window" ? base : withResolution(base, extras);
    const moves = movesAtLanding(plan, latest, resolution);
    const who = scope === "domain" ? displayDomain(current.sender.domain) : current.sender.name?.trim() || displayAddress(current.sender.address);
    const place = piles[dest];
    const facts = () => ({
      consent, now: now(), ownAddresses, ...(firstImportDoneAt ? { firstImportDoneAt } : {}),
    });
    const shownNow = () => screeningShown(engine.verbRead(), subject.messages, dest, facts());
    const before = shownNow();
    const args = { sender: who, place };
    const readBack = (retro = applyRetro) =>
      screeningReadBack(engine.verbRead(), current.message.id, current.address, dest, scope, { ...facts(), retro }, mailboxScope);
    const sayVerdict = (back: ReturnType<typeof readBack>, applying?: string) => {
      if (back && back.verdict.key !== "none") {
        const action = verdictAction(back.verdict, { scope, address: current.sender.address });
        const keptRule = back.verdict.key === "kept" ? back.verdict.rule : null;
        const line = t(verdictKeyOf(back.verdict), verdictArgs(back.verdict, {
          ...args, history: t("placeHistory"), label: placeLabel, domain: displayDomain,
        }));
        report(applying ? `${line} ${applying}` : line, action?.kind === "move" ? {
          action: t("verdictMoveThem", { still: action.ids.length }),
          duration: 8000,
          onAction: () => {
            if (!ownsEngine()) return;
            const originalMissing = engine.verbRead().get<EngineMessage>("message", current.message.id) === undefined;
            moveStayed(action.ids, dest, scope, current.sender.address, current.message.mailboxId, originalMissing);
          },
        } : action?.kind === "remove" && keptRule ? {
          action: t("verdictRemoveRule"), duration: 8000,
          onAction: () => {
            const live = readContact();
            if (!live || live.sender.address !== current.sender.address) return;
            const rows = live.rules ?? rulesList(live.read);
            const ruleId = live.rules ? pressRuleId(keptRule, rows) : action.ruleId;
            const rule = rows.find((rule) => rule.id === ruleId);
            if (!rule || ruleFingerprint(rule) !== ruleFingerprint(keptRule)) return;
            void press.mutateAndReport({ kind: "rule_delete", ruleId }, null, engine).then((ok) => {
              if (ok && ownsEngine()) choose(dest, scope, makeRule, applyRetro);
            });
          },
        } : undefined);
      }
    };
    const send = (mutation: EngineMutation) => {
      const scoped = mutation.kind === "screener_decide" && unsubscribeIds !== undefined
        ? { ...mutation, unsubscribeIds } : mutation;
      return press.fileAndRefresh(engine.mutate(over ? outrankCoveringDomains(over, scoped) : scoped));
    };
    const seedMove = latest[resolution].seedMove;
    const waiting = path === "decide" && plan.ruleMutations.length === 0
      ? screener.waiting.find((row) => row.id === subject.representativeId)
      : undefined;
    if (waiting) {
      screener.decide(waiting, dest, {
        read: false, scope, applyRetro, unsubscribeIds, reportPending: true, ...(seedMove ? { seedMove } : {}),
      });
      return;
    }
    if (plan.mutations.length === 0 && moves.length === 0 && extras.length === 0) {
      report(t("toastAlready", { sender: who, place }));
      return;
    }
    if (path !== "window") {
      void dispatchScreeningChange(plan, moves, send, moves.length, plan.ruleState === "promoted")
        .then((key) => {
          if (!key || !ownsEngine()) return;
          const back = successful.has(key) ? readBack() : null;
          sayVerdict(back);
          if (back?.verdict.key === "none" || !back) report(t(key, {
            ...args, count: pressGained(before, back?.shown ?? shownNow()),
          }));
        });
      return;
    }

    const moving = new Set(moves.map((move) => move.messageId));
    /* The letters the place does not hold yet: one list for the number said and for the rows shown. */
    const coming = latest[resolution].landing.filter((letter) => !moving.has(letter) && !before.includes(letter));
    const arriving = coming.length;
    // A screenful stands at the place at once; the rule's pass files the rest after the window.
    const beside = Math.min(arriving, PRESS_VISIBLE_ROWS);
    const inverses = moves.map((move) => inverseOfPress(current.read, move));
    const id = crypto.randomUUID();
    const receipts = moves.map((move) => moves.length === 1
      ? press.fileAndRefresh(engine.mutate(move, { key: id })) : send(move));
    const opened = press.routing.holdScreen({
      id, seedId: current.message.id, address: current.sender.address, scope, dest,
      messageIds: coming.slice(0, PRESS_VISIBLE_ROWS),
      note: { sender: who, place, count: moves.length }, makeRule, applyRetro, resolution,
      shown: (answer?.shown ?? []).map((rule) => ({ id: rule.id, fp: ruleFingerprint(rule) })),
      moves: receipts,
      ...(moves.length === 1 ? { moveMessageId: moves[0]!.messageId } : {}),
      after: ({ worst, results, mutations, changed, moved }) => {
        if (!ownsEngine() || worst === "superseded") return;
        if (worst === "rolled_back" || worst === "awaiting_organizer" || worst === "queued") {
          const key = screeningToast(plan, worst, moved, queuedWaitOf(results, browserOffline()));
          report(t(key, { ...args, count: moved }));
          return;
        }
        for (const rule of answer?.shown ?? []) {
          const term = termOf(rule);
          if (term && changed.includes(rule.id)) report(t("verdictChanged", { term }));
        }
        const back = readBack();
        if (!back) return;
        const ids = writtenRuleIds(mutations, results);
        const retro = !applyRetro || !makeRule ? "done" : ids ? retroOf(engine.verbRead(), ids) : "unknown";
        const rearming = retro === "applying" && plan.ruleState === "already";
        const applying = rearming
          ? t("toastCheckingOlder", { ...args, count: moved })
          : t("verdictApplying", { ...args, count: back.at });
        if (rearming && back.verdict.key === "applying") report(applying);
        else if (back.verdict.key === "none") {
          report(retro === "done" ? t("verdictAll", { ...args, count: back.at }) : applying);
        } else {
          const explainsBacklog = retro === "applying" && (rearming || back.verdict.key !== "applying");
          sayVerdict(back, explainsBacklog ? rearming ? applying : t("verdictApplyingRest") : undefined);
        }
        if (retro === "applying" && ids) {
          press.pressWatch.watch({
            ruleIds: ids,
            done: (state) => {
              if (state !== "done" || !ownsEngine()) return;
              const after = readBack(false);
              if (!after) return;
              const verdict = after.verdict.key;
              if (verdict === "none") report(t("verdictAll", { ...args, count: after.at }));
              else if (verdict === "still" || verdict === "stillLegacy" || verdict === "undecided") sayVerdict(after);
            },
          });
        }
      },
    });
    const terms = latest.groups
      .filter((group) => group.cause === "term-subject" || group.cause === "term-body")
      .map((group) => group.rule);
    const removed = terms.filter((rule) => answer?.shown.some((shown) => shown.id === rule.id));
    const short = { sender: reportSender(who), place };
    const ready = (own: number, pending: number, queued: number) => {
      if (pending) return t("toastMovePending", { ...short, count: own, pending });
      if (queued) return t("toastMoveWaiting", { ...short, count: own, queued });
      if (moves.length > own && own) return t("toastMovePartial", { ...short, count: own, failed: moves.length - own });
      // A press whose own letter was refused is not made, so nothing else stands at the place either.
      const count = own === 0 && moves.length > 0 ? 0 : own + beside;
      if (!makeRule) return t("toastMoved", { ...short, count });
      if (arriving > beside && count > 0) return t("toastCheckingOlder", { ...short, count });
      if (plan.ruleState === "already" && !plan.claimed) return t("toastAlreadyRuledRetro", { ...short, count });
      if (applyRetro && own === moves.length) {
        if (resolution === "remove" && removed.length)
          return t("toastPressRemoved", { ...args, rules: removed.length, term: termOf(removed[0]) });
        if (resolution === "keep" && terms.length === 1)
          return t("toastPressKeptOne", { ...args, term: termOf(terms[0]), keptPlace: placeLabel(terms[0]!.destination) });
        if (resolution === "keep" && terms.length > 1)
          return t("toastPressKeptMany", { ...args, rules: terms.length });
        if (latest.exception)
          return t("toastPressException", { ...args, domain: displayDomain(latest.exception.rule.match),
            domainPlace: placeLabel(latest.exception.rule.destination) });
      }
      return t("toastPressRuled", { ...short, count });
    };
    offerScreenMoves(press, engine, { address: current.sender.address, scope }, id, receipts, inverses, ready,
      t("toastRoutingUndoneRules"), opened.held ? undefined : (line) => {
        if (ownsEngine()) report(`${line} ${sessionText("noUndoHere")}`);
      });
  };

  const moveStayed = (
    ids: readonly string[], dest: ScreeningDest, scope: ScreeningScope, address: string,
    seedMailboxId: string, originalMissing = false,
  ) => {
    if (!ownsEngine()) return;
    const latest = engine.verbRead();
    const domain = scope === "domain" ? domainOf(address) : "";
    const key = senderKey(address);
    const eligible = ids.filter((id) => {
      const letter = latest.get<EngineMessage>("message", id);
      return letter && letter.accountId === session && mailboxIds.has(letter.mailboxId)
        && (letter.mailboxId === seedMailboxId || isOrganizedFolder(letter.physicalFolder ?? letter.folder))
        && (domain ? domainOf(letter.from.address) === domain : senderKey(letter.from.address) === key);
    });
    const wanted = FOLDER_OF_VIEW[dest];
    const { placeOf } = consentPartition(latest, options());
    const moving = eligible.filter((id) => placeOf.get(id) !== wanted);
    void moveInBatches(moving, wanted, (mutation) =>
      press.fileAndRefresh(engine.mutate(mutation)),
    ).then(({ moved, refused, waiting }) => {
      if (!ownsEngine()) return;
      const movedNotice = moved ? t("verdictMoved", { place: piles[dest], count: moved }) : null;
      const incompleteNotice = refused ? ohbox("pressPartlyRefused", { count: refused })
        : waiting ? ohbox("pressPartlyQueued", { count: waiting }) : null;
      if (originalMissing) {
        const outcome = incompleteNotice ?? movedNotice;
        report(outcome ? `${readerText("gone")} ${outcome}` : readerText("gone"));
        return;
      }
      if (movedNotice) report(movedNotice);
      if (incompleteNotice) report(incompleteNotice);
    });
  };

  const askAgain = () => {
    const current = readContact();
    if (!current) return;
    const subject = current.sender.scopes.sender;
    const destination = subject.ruled === null ? null : FOLDER_OF_VIEW[subject.ruled];
    if (destination === null || destination === FOLDER_OF_VIEW.screener) return;
    const allRules = current.rules ?? rulesList(current.read);
    const cutline = cutlineFor(options());
    const domainRule = allRules.find((rule) => rule.enabled && rule.kind === "domain"
      && ruleMatchKey(rule.match) === senderKey(current.sender.domain) && rule.destination === destination);
    if (domainRule) {
      report(t("toastAskAgainDomain", { domain: displayDomain(current.sender.domain) }));
      return;
    }
    const rules = allRules.filter((rule) =>
      rule.enabled && rule.kind === "sender" && ruleMatchKey(rule.match) === senderKey(current.sender.address)
      && !(rule.subjectContains ?? "").trim() && !(rule.bodyContains ?? "").trim()
      && FOLDER_OF_VIEW[subject.ruled!] === rule.destination,
    );
    const ids = subject.messages
      .filter((letter) => {
        const instant = messageInstant(letter);
        return letter.folder === destination && (cutline.allTime || (instant !== null && instant >= cutline.cutoff));
      })
      .map((letter) => letter.id);
    const writes = rules.length === 0 ? [{
      kind: "rule_create" as const, ruleKind: "sender" as const, match: senderKey(current.sender.address),
      destination: FOLDER_OF_VIEW.screener, applyRetro: false,
    }] : [...new Map(rules.map((rule) => [rule.id, rule])).values()].map((rule) => ({
      kind: "rule_update" as const, ruleId: rule.id, destination: FOLDER_OF_VIEW.screener, applyRetro: false,
    }));
    if (writes.length === 0 && ids.length === 0) return;
    const undo = [
      ...(rules.length === 0 ? inverseMutations(current.read, writes[0]!) : rules.map((rule) => ({
        kind: "rule_update" as const, ruleId: rule.id, destination: rule.destination, applyRetro: false,
        keepProvenance: true,
        release: { messageIds: ids, from: FOLDER_OF_VIEW.screener, to: rule.destination },
      }))),
      ...ids.flatMap((id) => inverseMutations(current.read, { kind: "move", messageId: id, folder: destination })),
    ];
    const separateMoves = writes.some((mutation) => mutation.kind === "rule_create");
    const releaseWindow = press.screenerRelease;
    if (releaseWindow && writes.every((mutation) => mutation.kind === "rule_update")) {
      const opened = releaseWindow.hold({
        id: crypto.randomUUID(), seedId: message.id, address: current.sender.address,
        from: destination, dest: "screener", messageIds: ids, after: () => {},
      });
      if (opened.held) {
        releaseWindow.toastWithUndo(t("toastAskAgain", { sender: displayAddress(current.sender.address) }), undo, {
          cancel: () => press.routing.undo(press.routing.subjectOf(current.sender.address)),
          undone: t("toastRoutingUndoneRules"),
          skipInversesOnCancel: true,
        });
        onClose();
        return;
      }
    }
    void Promise.all([
      ...writes.map((mutation) => press.fileAndRefresh(engine.mutate(
        mutation.kind === "rule_update"
          ? { ...mutation, release: { messageIds: ids, from: destination, to: FOLDER_OF_VIEW.screener } }
          : mutation,
      ))),
      ...(separateMoves
        ? ids.map((id) => press.fileAndRefresh(engine.mutate({ kind: "move", messageId: id, folder: FOLDER_OF_VIEW.screener })))
        : []),
    ]).then(() => {
      report(t("toastAskAgain", { sender: displayAddress(current.sender.address) }), undo.length > 0 ? {
        action: sessionText("undo"), duration: 8000, onAction: () => { for (const mutation of undo) void press.fileAndRefresh(engine.mutate(mutation)); },
      } : undefined);
      onClose();
    });
  };

  if (audit) {
    const rows = sender.scopes[audit].messages.filter((letter) => letter.accountId === session);
    return <SenderAuditPanel state={{
      title: audit === "domain" ? displayDomain(sender.domain) : displayAddress(sender.address),
      domain: audit === "domain",
      name: sender.name ?? undefined,
      rows,
    }} onClose={onClose} onBack={() => setAudit(null)} />;
  }
  if (subjectRule.sheet) return subjectRule.sheet;
  return <SenderMenu
    key={session}
    id={person.cardId}
    state={{ ...positionOf(person), messageId: message.id, address }}
    renderCard={(card, subjectRule, showAddress) => children(subjectRule, card, showAddress)}
    sender={sender}
    own={isOwnSubject(read, message.id, address, ownAddresses)}
    onClose={onClose}
    onChoose={choose}
    forecastFor={(dest, scope, makeRule, applyRetro) => {
      const current = readContact();
      return current ? forecast(current, dest, scope, makeRule, applyRetro) : null;
    }}
    movingFor={(scope, makeRule, applyRetro) => contactMoving(read, sender.scopes[scope], {
      seedId: address === undefined ? message.id : null, makeRule: makeRule || sender.scopes[scope].waiting, applyRetro,
      /* A rule of somebody else at the domain can keep a letter of its own: the count is "up to". */
      ...(scope === "domain" ? { others: othersCount(read, rules, sender) } : {}),
    })}
    rulesFor={(scope) => rulesInPlay({
      reader: read, placeOf: contact.placeOf, subject: sender.scopes[scope].messages,
      scope, match: ruleMatchOf(sender, scope),
    })}
    organizer={otherOrganizerOf(mailboxes, new Set([message.mailboxId]))}
    onAskAgain={sender.rules.length > 0 ? askAgain : undefined}
    autoUnsubscribe={disclosesUnsubscribe}
    unsubscribeAcknowledgements={unsubscribeAcknowledgements}
    lettersFor={(scope) => {
      const current = readContact();
      return current ? lettersFor(current, scope) : [];
    }}
    unsubscribeRecipientsFor={(scope) => {
      const current = readContact();
      return current ? recipientsFor(current, scope) : { ids: [], senders: 0 };
    }}
    mailboxNameOf={(id) => mailboxWord(id, "label")}
    stayedFor={stayedFor}
    onMoveToo={(ids, dest) => {
      moveStayed(ids, dest, "domain", sender.address, message.mailboxId);
      onClose();
    }}
    onOpenDetail={setAudit}
    onSubjectRule={subjectRule.available ? () => subjectRule.begin(person.anchor) : undefined}
  />;
}

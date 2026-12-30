import { canonicalDestination } from "@trafficflow/core/folder-name";
import { pressGained, ruleMatchKey, ruleTwins, rulesList } from "@ohmail/client-engine";
import type { ContactChoice } from "./contact-screening.js";
import { retroOf, screeningReadBack, screeningShown, verdictSentence } from "./press-verdict.js";
import {
  domainOf,
  ruleMatchOf,
  type ScreeningPlan,
  type ScreeningToastKey,
  type SenderScreening,
} from "./sender-screening.js";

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
export function pressReading(
  input: ContactChoice,
  sender: SenderScreening,
  onSender: boolean,
  plan: ScreeningPlan,
) {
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
  const there = canonicalDestination(plan.wanted);
  /** The rules of an address the press is about: its own, or at a whole domain everybody's there. */
  const inside = () =>
    rulesList(engine.verbRead()).filter(
      (rule) =>
        rule.enabled &&
        rule.kind === "sender" &&
        (scope === "domain"
          ? domainOf(ruleMatchKey(rule.match)) === sender.domain
          : ruleMatchKey(rule.match) === sender.key),
    );
  /** The rules now filing to the place for the press: each walks its own letters. */
  const standing = () =>
    [
      ...ruleTwins(rulesList(engine.verbRead()), scope, ruleMatchOf(sender, scope)),
      ...(scope === "domain" ? inside() : []),
    ]
      .filter((rule) => canonicalDestination(rule.destination) === there)
      .map((rule) => rule.id);
  /** A rule of somebody inside the press still files their next letter elsewhere. */
  const elsewhere = () => inside().some((rule) => canonicalDestination(rule.destination) !== there);
  /** The highest number a sentence of this press has said; a later running number below it would go back. */
  let soFar = 0;
  const remember = (count: number) => {
    if (count > soFar) soFar = count;
  };
  const last = (key: ScreeningToastKey, note: Note, said?: number) => {
    const verdict = stayed(false);
    const now = told(note);
    /* Why something stayed is said whatever the number; the number alone only where it is another one. */
    if (verdict && verdict.key !== "none") {
      // The pass is on: a number below one already said would read as fewer letters moved, so the
      // numberless sentence stands in its place. The last sentence is the truth and says its number.
      if (verdict.key === "applying" && verdict.count < soFar) toast(t("screening.verdictApplyingRest"));
      else {
        remember(verdict.count);
        toast(verdictSentence((k, values) => t(`screening.${k}`, values), verdict, note.sender, note.place));
      }
    } else if (now.count !== said) toast(t(`screening.${elsewhere() ? "verdictAll" : key}`, now));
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
      remember(note.count);
      if (!watch(() => last(key, note)) && stayed(true)?.key !== "applying") return last(key, note);
      const now = told(note);
      remember(now.count);
      toast(t(`screening.${now.count > 0 ? "toastCheckingOlder" : "verdictApplyingRest"}`, now));
    },
    /** After an offer that already said its own number: a word only where the pass came to another one. */
    whenFiled(key: ScreeningToastKey, note: Note) {
      if (!facts || !plan.retro) return;
      remember(note.count);
      const done = () => last(key, note, note.count);
      if (!watch(done) && retroOf(engine.verbRead(), standing()) === "done") done();
    },
  };
}

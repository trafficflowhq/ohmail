import type { EngineMessage, RuleEntity } from "@ohmail/wire";
import {
  domainOfAddress,
  PRESS_VISIBLE_ROWS,
  ruleMatchKey,
  rulesList,
  weAnswered,
  type EntityReader,
} from "@ohmail/client-engine";
import { GATE_FOLDER, isOrganizedFolder } from "@trafficflow/core/destinations";
import { countedOf, type ScreeningSubject, type SenderScreening } from "./sender-screening.js";

export interface ContactMoving {
  /** How many of the counted letters a press on another place moves. */
  moves: number;
  /** How many it leaves where they are although the mail already here was asked for. */
  stays: number;
  /**
   * Every counted letter lies in one place AND no sender rule of another at the domain stands to
   * keep a letter of its own — with such a rule the number is an "up to", not the same for each.
   */
  exact: boolean;
}

/**
 * THE RULES OF OTHERS AT A PRESSED DOMAIN: every enabled sender rule of somebody else there — the
 * ones a whole-domain press leaves standing unless the person says otherwise. Any of them can keep
 * a letter at its own place, which is why a count drawn under one is "up to", never exact.
 */
export function othersCount(
  reader: EntityReader,
  rules: readonly RuleEntity[] | undefined,
  sender: SenderScreening,
): number {
  if (sender.domain === "") return 0;
  const all = rules ?? rulesList(reader);
  return all.filter((r) => {
    if (!r.enabled || r.kind !== "sender") return false;
    const key = ruleMatchKey(r.match);
    return key !== "" && key !== sender.key && domainOfAddress(key) === sender.domain;
  }).length;
}

/**
 * WHAT A PRESS WILL MOVE, SAID BEFORE IT. The rule's own pass leaves alone what the person has dealt with: a letter
 * set aside, answered, or placed by hand, and one in a folder of their own; a letter waiting at the gate goes along.
 * The letter the card was opened on moves in any case. With no rule the press moves the letters itself, a screenful.
 * `others` names the sender rules of others at the domain, counted by the card once — any of them may keep a letter,
 * so the count under them is "up to" and not exact.
 */
export function contactMoving(
  reader: EntityReader,
  subject: ScreeningSubject,
  o: { seedId: string | null; makeRule: boolean; applyRetro: boolean; others?: number },
): ContactMoving {
  const counted = countedOf(subject);
  const goes = (m: EngineMessage): boolean => {
    const at = m.physicalFolder ?? m.folder;
    if (!isOrganizedFolder(at)) return false;
    if (m.id === o.seedId) return true;
    const free = (m.triage?.state ?? "none") === "none";
    if (!o.makeRule) return free;
    if (at === GATE_FOLDER) return free;
    return o.applyRetro && free && m.placeDecided !== true && !weAnswered(reader, m);
  };
  const moves = subject.messages.filter(goes).length;
  return {
    moves: o.makeRule ? moves : Math.min(moves, PRESS_VISIBLE_ROWS),
    stays: o.makeRule && o.applyRetro ? Math.max(0, counted - moves) : 0,
    exact: subject.places.length === 1 && (o.others ?? 0) === 0,
  };
}

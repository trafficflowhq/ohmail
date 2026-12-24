import type { EngineMutation, Folder, RuleEntity as RuleDTO, RuleKeyAddress } from "@ohmail/wire";
import { canonicalDestination } from "@trafficflow/core/folder-name";
import { ruleMatchKey } from "@trafficflow/core/rule-order";
import { outranks } from "./consent-cutline.js";
import { storedRuleDestination } from "./selectors.js";

/**
 * A SUBJECT'S RULE TWINS AND WHAT A SCREENING PRESS WRITES OVER THEM — the ladder past the gate,
 * one function for the web sheet and the phone's. The twins are the enabled, term-free rules of
 * one kind naming one match; a term rule is a slice, never a twin. `already` is asked of the
 * WINNER under the router's order ({@link outranks}): a losing twin at the pressed place files
 * nothing there. The press is ONE write over the winner: the server converges the key onto the
 * row a PATCH names and deletes the others, so a second write would name a row already gone.
 */
export type TwinPressState = "created" | "retargeted" | "already";

export interface TwinPress {
  state: TwinPressState;
  /** At most one: the create, or the one PATCH over the winner (a retarget, a re-arm or a claim). */
  writes: EngineMutation[];
  /**
   * `already`, over a winner ohmail inferred: the press makes it the person's, so their automated
   * mail follows it too (`people_only` refiles an inference's). The toast says that, not "already".
   */
  claimed: boolean;
}

/** `match` is the caller's normalized address or domain — the string a created rule carries. */
export function ruleTwins(rules: readonly RuleDTO[], kind: "sender" | "domain", match: string): RuleDTO[] {
  return rules.filter((r) => r.enabled
    && r.kind === kind
    && (r.subjectContains ?? "").trim() === ""
    && (r.bodyContains ?? "").trim() === ""
    && ruleMatchKey(r.match) === match);
}

/** The twin the router files the subject's mail by — the minimum under its order, input order aside. */
export function twinWinner(twins: readonly RuleDTO[]): RuleDTO | null {
  let winner: RuleDTO | null = null;
  for (const r of twins) if (winner === null || outranks(r, winner)) winner = r;
  return winner;
}

type KeyFields = { kind: string; match: string; subjectContains?: string | null; bodyContains?: string | null };

/** A rule's four-field key as the server's one-per-key writes compare it: kind, folded match, terms. */
export function ruleKeyOf(r: KeyFields): string {
  return JSON.stringify([r.kind, ruleMatchKey(r.match), r.subjectContains ?? null, r.bodyContains ?? null]);
}

/** The id a published rule with no row here is listed under (`rulesShown`): its key, nothing else. */
export function heldRuleId(r: KeyFields): string {
  return `held:${ruleKeyOf(r)}`;
}

/** The key {@link heldRuleId} wrote, or `null` for any other id (a twin's `#n` id included). */
export function heldRuleKey(id: string): RuleKeyAddress | null {
  if (!id.startsWith("held:")) return null;
  let v: unknown;
  try { v = JSON.parse(id.slice(5)); } catch { return null; }
  if (!Array.isArray(v) || v.length !== 4) return null;
  const [kind, match, subjectContains, bodyContains] = v as unknown[];
  const term = (t: unknown) => t === null || typeof t === "string";
  if (typeof kind !== "string" || typeof match !== "string" || match === "" || !term(subjectContains) || !term(bodyContains)) return null;
  const key = { kind, match, subjectContains: subjectContains as string | null, bodyContains: bodyContains as string | null };
  return heldRuleId(key) === id ? key : null;
}

/**
 * ONE ROW PER KEY, for a ladder that writes over a list of a sender's rules: the rows grouped by
 * their four-field key, the router's winner of each group (on before paused). The server converges
 * a key onto the row a PATCH names and a DELETE takes every row under its key, so a ladder that
 * wrote once per ROW would send a second write naming a row the first already removed (404).
 */
export function oneRowPerKey(rules: readonly RuleDTO[]): RuleDTO[] {
  const groups = new Map<string, RuleDTO[]>();
  for (const r of rules) {
    const k = ruleKeyOf(r);
    const g = groups.get(k);
    if (g) g.push(r); else groups.set(k, [r]);
  }
  return [...groups.values()].map((g) => twinWinner(g.filter((r) => r.enabled)) ?? g[0]!);
}

export function pressOverTwins(
  rules: readonly RuleDTO[], kind: "sender" | "domain", match: string, wanted: Folder, applyRetro: boolean,
): TwinPress {
  const twins = ruleTwins(rules, kind, match);
  if (twins.length === 0) {
    return { state: "created", writes: [{ kind: "rule_create", ruleKind: kind, match, destination: wanted, applyRetro }], claimed: false };
  }
  // An explicit `applyRetro: true` on a PATCH that does not move the rule is the server's re-arm,
  // in the STORED spelling: a re-arm moves nothing, so it never rewrites a pre-0.22 News rule.
  // With the backlog declined, the WINNER at the place is still CLAIMED when ohmail inferred it:
  // the same PATCH with `applyRetro: false` makes it the person's and moves nothing. Over twins the
  // PATCH is written even then, because it is what collapses them; a lone manual winner at the
  // place with the backlog declined is left alone.
  const winner = twinWinner(twins)!;
  const already = winner.destination === wanted;
  const claimed = already && winner.provenance !== "manual";
  const write = !already || applyRetro || claimed || twins.length > 1;
  const writes: EngineMutation[] = write
    ? [{ kind: "rule_update", ruleId: winner.id, destination: already ? storedRuleDestination(winner) : wanted, applyRetro }]
    : [];
  return {
    state: already ? "already" : "retargeted",
    writes,
    claimed,
  };
}

/** What a press names, and the address it was made on. */
export interface PressedSubjectKey { scope: "sender" | "domain"; match: string; address?: string }

/**
 * THE LADDER OF A PRESS, AND AT A WHOLE DOMAIN THE ADDRESS IT WAS MADE ON. An address outranks its domain, so an older
 * rule of the pressed address went on filing the very letters the person had in front of them, and the domain's rule
 * moved none ({@link pressedAddressWrites}). Other addresses' rules, "ask me again" included, are left to the question
 * the card asks ({@link pressForecast}).
 */
export function pressLadder(
  rules: readonly RuleDTO[], o: PressedSubjectKey, wanted: Folder, applyRetro: boolean,
): TwinPress {
  const press = pressOverTwins(rules, o.scope, o.match, wanted, applyRetro);
  const own = pressedAddressWrites(rules, o, wanted, applyRetro);
  if (own.length === 0) return press;
  const moved = own.some((w) => w.kind === "rule_update"
    && rules.some((r) => r.id === w.ruleId && canonicalDestination(r.destination) !== canonicalDestination(wanted)));
  return {
    ...press, writes: [...own, ...press.writes],
    ...(moved && press.state === "already" ? { state: "retargeted" as const, claimed: false } : {}),
  };
}

/**
 * The write a whole-domain press makes over the pressed address's own rule, a rule to the gate too: none at an address,
 * or where it has no rule. The app sends it, never the server's decide: a decision names a letter, and only the app
 * knows whether its sender is the one whose card or row was pressed. A server or an app from before it keeps the rule.
 */
export function pressedAddressWrites(
  rules: readonly RuleDTO[], o: Pick<PressedSubjectKey, "scope" | "address">, wanted: Folder, applyRetro: boolean,
): EngineMutation[] {
  if (o.scope !== "domain" || o.address === undefined) return [];
  const address = ruleMatchKey(o.address);
  return ruleTwins(rules, "sender", address).length === 0 ? [] : pressOverTwins(rules, "sender", address, wanted, applyRetro).writes;
}

/**
 * WHOEVER HAS A RULE OF THEIR OWN: the addresses an enabled rule for all their mail names, except those whose rule
 * already files to `wanted`. A decision for a domain leaves their waiting letters with that rule, as the server's does.
 */
export function ownRuleAddresses(rules: readonly RuleDTO[], wanted?: Folder): ReadonlySet<string> {
  const place = wanted === undefined ? null : canonicalDestination(wanted);
  return new Set(rules.filter((r) => r.enabled && r.kind === "sender"
    && (r.subjectContains ?? "").trim() === "" && (r.bodyContains ?? "").trim() === ""
    && canonicalDestination(r.destination) !== place).map((r) => ruleMatchKey(r.match)));
}

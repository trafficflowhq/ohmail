/**
 * WHICH OF THE ACCOUNT'S MAILBOXES A MESSAGE WAS DELIVERED TO, as a word.
 *
 * The source is the message's `mailboxId` and never its To/Cc: the header answer is absent on a
 * Bcc, names the list on list mail, and misses a plus or catch-all address the account cannot
 * recognise as its own. The `> 1` gate lives INSIDE the resolver so no consumer re-derives "does
 * this account have more than one address" — the divergence `FoldersRailGroup.mailboxCount`
 * exists to prevent — and so the gate can be asked without mounting a shell.
 */

import { isSharedProviderDomain } from "@trafficflow/core/rule-order";
import { displayAddress, displayDomain, hasVisibleName } from "../text/idn.js";
import { displayNameKey } from "../text/label-key.js";

/** What the resolver reads of a mailbox — `MailboxFacts`' three relevant fields, structurally. */
export interface MailboxLabelFact {
  id: string;
  address: string;
  displayName?: string | null;
}

/**
 * The memo key: sorted `[id, name, address]` triples as JSON, `ownAddressKey`'s shape and for its
 * reason — a poll that moved a field the label does not depend on must not rebuild the map. The
 * name slot is the trimmed nonempty displayName or null, never the address: a name becoming its own
 * address changes the label and the short form, so the key must move with it. The address rides
 * along because the short form reads it. JSON, never a join character: it escapes its own
 * delimiters, so no two distinct lists produce one string.
 */
export function mailboxLabelKey(facts: readonly MailboxLabelFact[] | null): string {
  if (facts === null) return "null";
  return JSON.stringify(facts.map((m) => [m.id, m.displayName?.trim() || null, m.address] as const).sort());
}

/**
 * ONE mailbox is no question, so the answer is silence; `null` facts (the demo, no `GET /mailboxes`
 * probe) are the same silence. Above one, the mailbox's own label, else the bare address, as the
 * "me" chip keeps it. `"label"` is the label alone, `null` where there is none, never the address:
 * for a sentence naming a mailbox beside one of its folders. `"short"` is the phone chip's form:
 * the label, else the half of the address that tells this account's mailboxes apart (the local
 * part, the domain when two share a local part, the address only when both halves collide or a
 * telling name reads like the half).
 * `"chip"` is a list row's form, see {@link mailboxChips}.
 */
/**
 * HOW MANY ADDRESSES the account's mailboxes carry. A removal leaves a row behind, one per remove of
 * the address, so a removed copy of a connected address is no second mailbox, while a removed mailbox
 * of another address still names the mail and folders it left.
 */
export function mailboxAddressCount(facts: readonly { address: string }[]): number {
  return new Set(facts.map((m) => m.address.trim().toLowerCase())).size;
}

/** A bare delivery address already named on the recipient line adds no routing information. */
export function distinctDeliveryLabel(
  label: string | null | undefined,
  recipients:
    | {
        to: readonly { address: string }[];
        cc: readonly { address: string }[];
      }
    | undefined,
  ownAddresses: readonly string[],
): string | null {
  if (!label || !recipients) return label ?? null;
  const key = label.toLowerCase();
  const matches = (address: string) => address.trim().toLowerCase() === key;
  const repeated =
    ownAddresses.some(matches) &&
    (recipients.to.some(({ address }) => matches(address)) ||
      recipients.cc.some(({ address }) => matches(address)));
  return repeated ? null : label;
}

/** Registry parts that stand before a country's top-level part, as in `co.uk`. */
const REGISTRY_PARTS: ReadonlySet<string> = new Set(["co", "com", "org", "net", "ac", "gov", "edu", "or"]);
const CHIP_LETTERS = 4;

/** The local name key as a display word: also case-insensitive, where address halves are compared. */
const shortKey = (value: string) => displayNameKey(value).toLowerCase();

const halves = (a: string): [string, string] => {
  const at = a.lastIndexOf("@");
  return at < 0 ? [a, ""] : [a.slice(0, at), a.slice(at + 1)];
};

/** The domain's own name without its top-level part; on a shared provider, where the domain says nothing, the local part. */
function chipStem(address: string): string {
  const [local, domain] = halves(address);
  if (!domain || isSharedProviderDomain(domain)) return local;
  const parts = displayDomain(domain).split(".").filter(Boolean);
  if (parts.length > 1) parts.pop();
  if (parts.length > 1 && REGISTRY_PARTS.has(parts.at(-1)!)) parts.pop();
  return parts.at(-1) ?? local;
}

/**
 * ONE SHORT WORD PER ADDRESS for a list row's chip, derived the same way for every mailbox: the stem's first
 * letters and an ellipsis. Two addresses with one stem are told apart by their local parts, then by the whole
 * address; two words that begin alike keep as many letters as it takes to differ.
 */
export function mailboxChips(addresses: readonly string[]): Map<string, string> {
  const all = [...new Set(addresses.map((a) => a.trim().toLowerCase()))];
  const once = (words: readonly string[], word: string) => words.filter((w) => w === word).length === 1;
  const stems = all.map(chipStem);
  const preferred = all.map((a, i) => (once(stems, stems[i]!) ? stems[i]! : halves(a)[0]));
  const words = all.map((a, i) => {
    const word = preferred[i]!;
    return once(stems, stems[i]!) || (word && once(preferred, word)) ? word : a;
  });
  return new Map(
    all.map((a, i) => {
      const letters = Array.from(words[i]!);
      const head = (n: number) => letters.slice(0, n).join("");
      let n = CHIP_LETTERS;
      while (n < letters.length && words.some((w, k) => k !== i && w.startsWith(head(n)))) n++;
      return [a, letters.length <= n + 1 ? words[i]! : `${head(n)}…`] as const;
    }),
  );
}

/**
 * The name a mailbox may be called by: its own, where no other address carries the same one. The name is the person's
 * as recipients see it, so two mailboxes of one person share it, and then only the address tells them apart.
 */
function tellingNames(facts: readonly MailboxLabelFact[]): (m: MailboxLabelFact) => string | null {
  const addresses = new Set(facts.map((m) => m.address.trim().toLowerCase()));
  const holders = new Map<string, Set<string>>();
  for (const m of facts) {
    const name = m.displayName?.trim();
    if (name && hasVisibleName(name)) {
      const key = shortKey(name);
      holders.set(key, (holders.get(key) ?? new Set()).add(m.address.trim().toLowerCase()));
    }
  }
  return (m) => {
    const name = m.displayName?.trim();
    if (!name || !hasVisibleName(name)) return null;
    // Read aloud, names in different capitals are one name, so they share one key and hold nothing apart.
    const key = shortKey(name);
    if (holders.get(key)!.size !== 1) return null;
    // A name that reads as another address names the wrong mailbox; fall back to the address.
    const own = m.address.trim().toLowerCase();
    return key === own || !addresses.has(key) ? name : null;
  };
}

export function mailboxLabelResolver(
  facts: readonly MailboxLabelFact[] | null,
): (mailboxId: string, form?: "short" | "label" | "chip") => string | null {
  if (facts === null || mailboxAddressCount(facts) <= 1) return () => null;
  const nameOf = tellingNames(facts);
  const byId = new Map(facts.map((m) => [m.id, nameOf(m) ?? m.address] as const));
  const addresses = [...new Set(facts.map((m) => m.address.trim().toLowerCase()))];
  const seen = (i: 0 | 1, v: string): number =>
    addresses.filter((a) => halves(a)[i] === v.toLowerCase()).length;
  // A telling name is not handed back as another mailbox's short form.
  const taken = new Set<string>();
  for (const m of facts) {
    const name = nameOf(m);
    if (name) taken.add(shortKey(name));
  }
  const free = (word: string) => !taken.has(shortKey(word));
  const shortById = new Map(
    facts.map((m) => {
      const named = nameOf(m);
      if (named) return [m.id, named] as const;
      const [local, domain] = halves(m.address);
      if (local && seen(0, local) === 1 && free(local)) return [m.id, local] as const;
      if (domain) {
        const shown = displayDomain(domain);
        if (seen(1, domain) === 1 && free(shown)) return [m.id, shown] as const;
      }
      return [m.id, displayAddress(m.address)] as const;
    }),
  );
  // One mailbox's local part can be another's domain: both say their whole address then.
  // A removed copy of the same address is the same mailbox to the person, and collides with nothing.
  const saidBy = new Map<string, Set<string>>();
  for (const m of facts) {
    const word = shortKey(shortById.get(m.id)!);
    saidBy.set(word, (saidBy.get(word) ?? new Set()).add(m.address.trim().toLowerCase()));
  }
  for (const m of facts)
    if (!nameOf(m) && saidBy.get(shortKey(shortById.get(m.id)!))!.size > 1)
      shortById.set(m.id, displayAddress(m.address));
  const labelById = new Map(facts.map((m) => [m.id, nameOf(m)] as const));
  const chips = mailboxChips(addresses);
  const chipById = new Map(
    facts.map((m) => [m.id, chips.get(m.address.trim().toLowerCase()) ?? null] as const),
  );
  const forms = { label: labelById, short: shortById, chip: chipById };
  return (mailboxId: string, form?: "short" | "label" | "chip") =>
    (form ? forms[form] : byId).get(mailboxId) ?? null;
}

import { and, eq, inArray, or } from "drizzle-orm";
import { contacts, ruleRemovals, rules } from "./schema-mail.js";
import type { Tx } from "./change-log.js";
import { ruleMatchKeySql } from "./rule-match-sql.js";

/** Addresses one statement keys, under every store's bind limit. */
const DECIDED_CHUNK = 500;

/**
 * People already known or decided. A contact, a rule on the address or domain, or a rule
 * removed for either key keeps a person out of silent learning and out of the review's new
 * recipients. A rule counts regardless of destination, whether it is paused, or its conditions.
 */
export async function knownOrDecidedCorrespondents(
  db: Tx, accountId: string, addresses: readonly string[],
): Promise<Set<string>> {
  const wanted = [...new Set(addresses.map((a) => a.trim().toLowerCase()).filter((a) => a.includes("@")))];
  const out = new Set<string>();
  for (let at = 0; at < wanted.length; at += DECIDED_CHUNK) {
    const part = wanted.slice(at, at + DECIDED_CHUNK);
    const domains = [...new Set(part.map((a) => a.slice(a.lastIndexOf("@") + 1)))];
    const byKey = (kind: string, key: string): void => {
      for (const a of part) if (kind === "sender" ? a === key : a.slice(a.lastIndexOf("@") + 1) === key) out.add(a);
    };
    const ruleKey = ruleMatchKeySql(rules.match);
    const ruled = await db.select({ kind: rules.kind, key: ruleKey }).from(rules)
      .where(and(eq(rules.accountId, accountId), or(
        and(eq(rules.kind, "sender"), inArray(ruleKey, part)),
        and(eq(rules.kind, "domain"), inArray(ruleKey, domains)),
      )));
    for (const r of ruled) byKey(r.kind, String(r.key));
    const removedKey = ruleMatchKeySql(ruleRemovals.match);
    const removed = await db.select({ kind: ruleRemovals.kind, key: removedKey }).from(ruleRemovals)
      .where(and(eq(ruleRemovals.accountId, accountId), or(
        and(eq(ruleRemovals.kind, "sender"), inArray(removedKey, part)),
        and(eq(ruleRemovals.kind, "domain"), inArray(removedKey, domains)),
      )));
    for (const r of removed) byKey(r.kind, String(r.key));
    const open = part.filter((address) => !out.has(address));
    if (open.length === 0) continue;
    const known = await db.select({ address: contacts.address }).from(contacts)
      .where(and(eq(contacts.accountId, accountId), inArray(contacts.address, open)));
    for (const { address } of known) out.add(address);
  }
  return out;
}

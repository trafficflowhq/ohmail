import { and, desc, eq, isNull, ne, sql } from "drizzle-orm";
import { mailboxes, users, type Tx } from "@trafficflow/db";
import { GENERIC_NAME_TOKENS } from "@trafficflow/core/mail";
import { isSharedProviderDomain } from "@trafficflow/core/rule-order";
import { isRobotAddress } from "@trafficflow/core/seed-filters";
import type { ServiceContext } from "./context.js";

/** `Zoë` and `zoe` are one word. */
const fold = (text: string): string => text.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase();
const words = (text: string): string[] => fold(text).split(/[^\p{L}\p{N}]+/u).filter(Boolean);

/**
 * DOES THE ADDRESS ITSELF SAY THIS NAME? One of its words, alone or run together with another word or initial of the
 * name: `anna`, `berger.a`, `aberger`, `annab`, `bergeranna`. Digits are nobody's name; `releases` does not say Lea.
 */
export function addressSaysName(local: string, name: string): boolean {
  const named = words(name).filter((word) => word.length > 1);
  const pieces = new Set(named.flatMap((word) => [word, word[0]!]));
  return fold(local).split(/[^\p{L}]+/u).some((part) => named.some((word) => word.length > 2 && (
    part === word
    || (part.startsWith(word) && pieces.has(part.slice(word.length)))
    || (part.endsWith(word) && pieces.has(part.slice(0, -word.length)))
  )));
}

/** At a provider private people use, an address that is neither a role nor a machine's is one person's. */
function privateAddress(address: string, local: string): boolean {
  return isSharedProviderDomain(address.slice(address.lastIndexOf("@") + 1).toLowerCase()) && !isRobotAddress(address)
    && !words(local).some((word) => GENERIC_NAME_TOKENS.has(word));
}

/**
 * WHOSE NAME A NEWLY CONNECTED MAILBOX SENDS UNDER where the connect named nobody: the name the person gave at sign-up,
 * stored on the row so Settings shows it and can take it away. Only at the connect: a stored row without a name was
 * either emptied by its owner or has always sent the bare address, and neither starts to carry a name by itself.
 *
 * Only where the address speaks for that person: it says the name itself, or it is the account's first mailbox and at
 * a provider private people use. Everything else (hello@, praxis@, a second address under a pseudonym) sends the bare address until its owner
 * says otherwise: a name left out can be added, one that went out cannot be taken back. An address connected again
 * keeps what its last row held.
 */
export async function signUpNameFor(tx: Tx, ctx: ServiceContext, address: string): Promise<string | null> {
  if (ctx.userId === null) return null;
  const [before] = await tx.select({ name: mailboxes.displayName }).from(mailboxes)
    .where(and(eq(mailboxes.accountId, ctx.accountId), isNull(mailboxes.erasedAt),
      sql`lower(${mailboxes.address}) = lower(${address})`))
    .orderBy(desc(mailboxes.createdAt)).limit(1);
  if (before) return before.name;
  const [user] = await tx.select({ name: users.displayName }).from(users)
    .where(and(eq(users.id, ctx.userId), eq(users.accountId, ctx.accountId))).limit(1);
  const name = user?.name.replace(/\s+/g, " ").trim() ?? "";
  // A name the edit form would refuse is never written here either; an address typed as the name says nothing new.
  if (name === "" || name.includes("@") || /[\u0000-\u001f\u007f-\u009f]/.test(name) || Array.from(name).length > 100) return null;
  const local = address.slice(0, address.lastIndexOf("@"));
  if (addressSaysName(local, name)) return name;
  if (!privateAddress(address, local)) return null;
  const [other] = await tx.select({ id: mailboxes.id }).from(mailboxes)
    .where(and(eq(mailboxes.accountId, ctx.accountId), ne(mailboxes.status, "disabled"))).limit(1);
  return other ? null : name;
}
